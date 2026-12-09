import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { makeFunctionReference } from "convex/server";
import { convexTest, type TestConvex } from "convex-test";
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
let requests: Array<{ url: string; request?: RequestInit }>;
const oldConnectionKey = process.env["CONNECTION_KEY"];
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
const action = (name: string) => makeFunctionReference<"action">(name);
const allow = (permission: "read" | "classify", instance = model) =>
  t.mutation(makeFunctionReference<"mutation">("connection:allow"), {
    connection, ...caller, grants: [{ resourceType: "classifier", instance, permission }],
  });
const classify = (id = model) => t.action(action("classifiers:classify"), { connection, caller, id, state, questions });

beforeEach(async () => {
  requests = [];
  classifyResponse = () => Response.json(fixture);
  const fakeFetch = async (input: Parameters<typeof fetch>[0], request?: Parameters<typeof fetch>[1]) => {
    const url = String(input);
    requests.push({ url, request });
    if (url === "https://api.typesafe.ai/v1/models") return Response.json({ models: [{ name: model }] });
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
