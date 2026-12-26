import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { makeFunctionReference, type FunctionArgs } from "convex/server";
import { convexTest, type TestConvex } from "convex-test";
import { api } from "../src/component/_generated/api";
import { classifierResource, credentialFor } from "../src/component/credential";
import schema from "../src/component/schema";

const modules = {
  "/convex/_generated/api.js": async () => ({}),
  "/convex/connection.ts": () => import("../src/component/connection"),
  "/convex/classifiers.ts": () => import("../src/component/classifiers"),
};
const caller = { holder: "workflow:skill-refinement", organization: "example" };
const key = "fake-typesafe-key-for-gate-test";
const model = "jev-latest";
const questions = {
  relevant: { type: "yesNo", instructions: { question: "Does it apply?" } },
  route: { type: "choice", instructions: "Where should this go?", criteria: { keep: null, revise: "Needs edits" } },
};
const state = { text: "Use the documented API." };
const fixture = {
  model: "jev-version",
  answers: {
    relevant: { type: "noul", noul: 0.97 },
    route: { type: "choice", choice: "keep", confidence: 0.83, probabilities: { keep: 0.83, revise: 0.17 } },
  },
  usage: { input_tokens: 24, output_tokens: 2 },
};

let t: TestConvex<typeof schema>;
let connection: string;
let classifyResponse: () => Response;
let modelsResponse: () => Response;
let requests: Array<{ url: string; request?: RequestInit }>;
const oldConnectionKey = process.env["CONNECTION_KEY"];
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
const action = (name: string) => makeFunctionReference<"action">(name);
const allow = (permission: "read" | "classify", instance = model, immutableId?: string) =>
  t.mutation(api.connection.allow, {
    connection, ...caller, grants: [{ resourceType: "classifier", instance, permission, immutableId }],
  });
const capacity = (overrides: Partial<FunctionArgs<typeof api.classifiers.capacity>> = {}) =>
  t.query(api.classifiers.capacity, { connection, caller, id: model, model, ...overrides });
const classify = (id = model) => t.action(action("classifiers:classify"), { connection, caller, id, state, questions });

beforeEach(async () => {
  requests = [];
  classifyResponse = () => Response.json(fixture);
  modelsResponse = () => Response.json({ models: [{ name: model }] });
  const fakeFetch = async (input: Parameters<typeof fetch>[0], request?: Parameters<typeof fetch>[1]) => {
    const url = String(input);
    requests.push({ url, request });
    if (url === "https://api.typesafe.ai/v1/models") return modelsResponse();
    if (url === "https://api.typesafe.ai/v1/systemone") return classifyResponse();
    throw new Error("unexpected fetch in the fake TypeSafe test");
  };
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(fakeFetch, {
    preconnect: () => { throw new Error("unexpected preconnect in the fake TypeSafe test"); },
  }));
  process.env["CONNECTION_KEY"] = `1:${btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))}`;
  t = convexTest(schema, modules);
  const result = await t.action(action("connection:connect"), {
    organization: caller.organization, reach: [model], blob: key, requested: [classifierResource],
  });
  expect(result).toMatchObject({ status: "connected" });
  connection = result.connection;
  expect(JSON.stringify(result)).not.toContain(key);
  expect(requests).toHaveLength(1);
  requests.length = 0;
});

afterEach(() => {
  fetchSpy.mockRestore();
  if (oldConnectionKey === undefined) delete process.env["CONNECTION_KEY"];
  else process.env["CONNECTION_KEY"] = oldConnectionKey;
});

test("sign-in reads the declared offer and rejects an unchecked selection before using the API key", async () => {
  const offers = await t.query(makeFunctionReference<"query">("connection:offers"), {});
  expect(offers).toEqual([{
    ...classifierResource, label: expect.any(String), description: expect.any(String), permissions: ["read", "classify"],
  }]);
  expect(await t.query(makeFunctionReference<"query">("connection:schema"), {})).toEqual([
    expect.objectContaining({
      provider: "classifier",
      resourceTypes: [expect.objectContaining({ name: "classifier", module: "classifiers", permissions: ["read", "classify"] })],
    }),
  ]);
  const request = makeFunctionReference<"query">("connection:request");
  const requested = [classifierResource];
  const plan = credentialFor({ requested });
  const replacing = { connection, organization: caller.organization };
  expect(await t.query(request, { requested })).toMatchObject(plan);
  expect(await t.query(request, { requested, replacing })).toMatchObject(plan);
  expect(await t.query(request, { requested: [], replacing })).toMatchObject({ status: "refused" });
  expect(await t.action(action("connection:connect"), {
    organization: caller.organization, reach: [model], blob: key, requested: [],
  })).toMatchObject({ status: "refused" });
  expect(requests).toEqual([]);
});

test("capacity checks the current classify grant without opening the key or contacting TypeSafe", async () => {
  delete process.env["CONNECTION_KEY"];
  expect(await capacity()).toBeNull();
  await allow("read");
  expect(await capacity()).toBeNull();
  await allow("classify");
  expect(await capacity()).toEqual({ available: true, windows: [] });
  expect(await capacity({ model: "jev-other" })).toBeNull();
  expect(await capacity({ id: "JEV-latest", model: "JEV-latest" })).toBeNull();
  expect(await capacity({ caller: { ...caller, holder: "workflow:other" } })).toBeNull();
  expect(await capacity({ caller: { ...caller, organization: "other" } })).toBeNull();
  expect(await capacity({ connection: "missing" })).toBeNull();
  await allow("classify", "jev-other");
  expect(await capacity()).toBeNull();
  expect(requests).toEqual([]);
});

test("capacity enforces the provider's model format, connection reach and immutable grants", async () => {
  await allow("classify", model, "jev-other");
  expect(await capacity()).toBeNull();
  await allow("classify", model, model);
  expect(await capacity()).toEqual({ available: true, windows: [] });
  await allow("classify", "*");
  expect(await capacity()).toEqual({ available: true, windows: [] });
  expect(await capacity({ id: "jev-other", model: "jev-other" })).toBeNull();
  await t.run(async (ctx) => {
    const row = await ctx.db.query("connections").unique();
    if (row === null) throw new Error("missing fixture connection");
    await ctx.db.patch(row._id, { reach: ["*"] });
  });
  for (const id of ["", "*", "jev/latest", "jev latest"]) {
    expect(await capacity({ id, model: id })).toBeNull();
  }
  expect(requests).toEqual([]);
});

test("capacity distinguishes disabled classifiers from an expired connection", async () => {
  await allow("classify");
  const id = await t.run(async (ctx) => {
    const row = await ctx.db.query("connections").unique();
    if (row === null) throw new Error("missing fixture connection");
    await ctx.db.patch(row._id, { resources: [] });
    return row._id;
  });
  expect(await capacity()).toBeNull();
  await t.run((ctx) => ctx.db.patch(id, { resources: undefined, expiresAt: 0 }));
  expect(await capacity()).toEqual({ available: false, windows: [] });
  expect(requests).toEqual([]);
});

test("opens the sealed key only after the grant and sends one batch to TypeSafe", async () => {
  await allow("classify");
  const stored = await t.run(async (ctx) => ctx.db.query("connections").unique());
  expect(stored?.sealed).toBeTruthy();
  expect(stored?.resources).toEqual([classifierResource]);
  expect(JSON.stringify(stored)).not.toContain(key);

  expect(await classify()).toEqual({
    status: "classified",
    model: "jev-version",
    answers: { relevant: 0.97, route: { choice: "keep", confidence: 0.83, probabilities: { keep: 0.83, revise: 0.17 } } },
    inputTokens: 24,
    outputTokens: 2,
  });
  expect(requests).toHaveLength(1);
  const call = requests[0]!;
  expect(call.url).toBe("https://api.typesafe.ai/v1/systemone");
  expect(call.request?.method).toBe("POST");
  const headers = new Headers(call.request?.headers);
  expect(headers.get("authorization")).toBe(`Bearer ${key}`);
  expect(headers.get("typesafe-danger-zone-long-context")).toBe("true");
  expect(JSON.parse(String(call.request?.body))).toEqual({
    model, state, questions: { ...questions, relevant: { ...questions.relevant, type: "noul" } },
  });
});

test("read grants and models outside reach cannot call TypeSafe", async () => {
  await allow("read");
  expect(await classify()).toMatchObject({ status: "refused" });
  await allow("classify", "*");
  expect(await classify("jev-other")).toMatchObject({ status: "refused" });
  expect(requests).toEqual([]);
});

test("a legacy API key retains classifier coverage and the original model grant", async () => {
  await allow("classify");
  await t.run(async (ctx) => {
    const row = await ctx.db.query("connections").unique();
    if (row === null) throw new Error("missing fixture connection");
    await ctx.db.patch(row._id, { resources: undefined });
  });
  expect(await classify("jev-other")).toMatchObject({ status: "refused" });
  expect(requests).toEqual([]);
  expect(await classify()).toMatchObject({ status: "classified" });
});

test("maps upstream outages without returning upstream body text", async () => {
  await allow("classify");
  for (const [status, text] of [[429, key], [503, key], [400, `Unknown model: ${key}`]] as const) {
    classifyResponse = () => new Response(text, { status });
    const result = await classify();
    expect(result).toMatchObject({ status: "unavailable" });
    expect(JSON.stringify(result)).not.toContain(key);
  }
});

test("the gate refuses a well-formed reply that echoes the key", async () => {
  await allow("classify");
  classifyResponse = () => Response.json({ ...fixture, model: key });
  const result = await classify();
  expect(result).toMatchObject({ status: "refused" });
  expect(JSON.stringify(result)).not.toContain(key);
});

const status = async () => (await t.query(makeFunctionReference<"query">("connection:forOrganization"), { organization: caller.organization }))[0].status;
const read = () => t.action(action("classifiers:get"), { connection, caller, id: model });
const allowBoth = () => t.mutation(api.connection.allow, {
  connection, ...caller, grants: (["read", "classify"] as const).map((permission) => ({ resourceType: "classifier", instance: model, permission })),
});

test.each([
  { name: "a classification", refuse: () => { classifyResponse = () => new Response(key, { status: 401 }); }, call: () => classify() },
  { name: "reading the models", refuse: () => { modelsResponse = () => new Response(key, { status: 401 }); }, call: read },
])("the account's sign-in is expired once TypeSafe refuses the key on $name, until a new key is given", async ({ refuse, call }) => {
  await allowBoth();
  expect(await status()).toEqual({ _tag: "Connected" });
  refuse();
  const answer = await call();
  expect(answer).toMatchObject({ status: "refused", reason: expect.stringContaining("sign in again") });
  expect(JSON.stringify(answer)).not.toContain(key);
  expect(await status()).toEqual({ _tag: "SignInExpired" });
  modelsResponse = () => Response.json({ models: [{ name: model }] });
  await t.action(action("connection:connect"), { organization: caller.organization, reach: [model], blob: key, requested: [classifierResource] });
  expect(await status()).toEqual({ _tag: "Connected" });
});

test.each([403, 408, 429, 500, 529])("HTTP %i leaves the account connected", async (code) => {
  await allowBoth();
  classifyResponse = () => new Response(null, { status: code });
  modelsResponse = () => new Response(null, { status: code });
  expect(["refused", "unavailable"]).toContain((await classify()).status);
  expect(await read()).toMatchObject({ status: "refused" });
  expect(await status()).toEqual({ _tag: "Connected" });
});
