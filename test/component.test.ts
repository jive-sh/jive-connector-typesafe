import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { makeFunctionReference } from "convex/server";
import { convexTest, type TestConvex } from "convex-test";
import { Array as Arr, Option, Schema, Struct } from "effect";
import type { DatabaseReader } from "../src/component/_generated/server";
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
type Args = Record<string, unknown>;
/** An object as it crosses to the component or back, where a field can be null, from its JSON. */
const wire = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)));
/** The first item, or a failure that says there is none. */
const first = <A>(list: ReadonlyArray<A>): A => Option.getOrThrow(Arr.head(list));
const questions = {
  relevant: { type: "yesNo", instructions: { question: "Does it apply?" } },
  route: { type: "choice", instructions: "Where should this go?", criteria: wire('{"keep":null,"revise":"Needs edits"}') },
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
let requests: Array<Request>;
const maybeOldConnectionKey = Option.fromUndefinedOr(process.env["CONNECTION_KEY"]);
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
const action = (name: string, args: Args) => t.action(makeFunctionReference<"action", Args, unknown>(name), args);
const query = (name: string, args: Args) => t.query(makeFunctionReference<"query", Args, unknown>(name), args);
const granted = (grants: ReadonlyArray<Args>) =>
  t.mutation(makeFunctionReference<"mutation", Args, unknown>("connection:allow"), { connection, ...caller, grants });
const grantOf = (permission: "read" | "classify", instance = model) => ({ resourceType: "classifier", instance, permission });
const allow = (permission: "read" | "classify", instance = model) => granted([grantOf(permission, instance)]);
/** What the installing app is told of the model's capacity, or none for its null. */
const capacity = async (overrides: Args = {}) => Option.fromNullOr(await query("classifiers:capacity", { connection, caller, id: model, model, ...overrides }));
const available = { available: true, windows: [] };
const classify = (id = model) => action("classifiers:classify", { connection, caller, id, state, questions });
const connect = (changes: Args = {}) =>
  action("connection:connect", {
    organization: caller.organization,
    reach: [model],
    blob: key,
    requested: [classifierResource],
    ...changes,
  });
/** The one stored connection. */
const stored = async (db: DatabaseReader) => Option.getOrThrow(Option.fromNullOr(await db.query("connections").withIndex("by_creation_time").unique()));

beforeEach(async () => {
  requests = [];
  classifyResponse = () => Response.json(fixture);
  modelsResponse = () => Response.json({ models: [{ name: model }] });
  const fakeFetch = async (...asked: Parameters<typeof fetch>) => {
    const request = new Request(...asked);
    const { url } = request;
    requests.push(request);
    if (url === "https://api.typesafe.ai/v1/models") return modelsResponse();
    if (url === "https://api.typesafe.ai/v1/systemone") return classifyResponse();
    throw new Error("unexpected fetch in the fake TypeSafe test");
  };
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(fakeFetch, {
      preconnect: () => {
        throw new Error("unexpected preconnect in the fake TypeSafe test");
      },
    }),
  );
  process.env["CONNECTION_KEY"] = `1:${btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))}`;
  t = convexTest(schema, modules);
  const result = await connect();
  connection = Schema.decodeUnknownSync(Schema.Struct({ status: Schema.Literal("connected"), connection: Schema.String }))(result).connection;
  expect(JSON.stringify(result)).not.toContain(key);
  expect(requests).toHaveLength(1);
  requests.length = 0;
});

afterEach(() => {
  fetchSpy.mockRestore();
  if (Option.isNone(maybeOldConnectionKey)) delete process.env["CONNECTION_KEY"];
  else process.env["CONNECTION_KEY"] = maybeOldConnectionKey.value;
});

test("sign-in reads the declared offer and rejects an unchecked selection before using the API key", async () => {
  const offers = await query("connection:offers", {});
  expect(offers).toEqual([
    {
      ...classifierResource,
      label: expect.any(String),
      description: expect.any(String),
      permissions: ["read", "classify"],
    },
  ]);
  expect(await query("connection:schema", {})).toEqual([
    expect.objectContaining({
      provider: "classifier",
      resourceTypes: [expect.objectContaining({ name: "classifier", module: "classifiers", permissions: ["read", "classify"] })],
    }),
  ]);
  const requested = [classifierResource];
  const plan = credentialFor({ requested });
  const replacing = { connection, organization: caller.organization };
  expect(await query("connection:request", { requested })).toMatchObject(plan);
  expect(await query("connection:request", { requested, replacing })).toMatchObject(plan);
  expect(await query("connection:request", { requested: [], replacing })).toMatchObject({ status: "refused" });
  expect(await connect({ requested: [] })).toMatchObject({ status: "refused" });
  expect(requests).toEqual([]);
});

test("capacity checks the current classify grant without opening the key or contacting TypeSafe", async () => {
  delete process.env["CONNECTION_KEY"];
  expect(await capacity()).toEqual(Option.none());
  await allow("read");
  expect(await capacity()).toEqual(Option.none());
  await allow("classify");
  expect(await capacity()).toEqual(Option.some(available));
  expect(await capacity({ model: "jev-other" })).toEqual(Option.none());
  expect(await capacity({ id: "JEV-latest", model: "JEV-latest" })).toEqual(Option.none());
  expect(await capacity({ caller: { ...caller, holder: "workflow:other" } })).toEqual(Option.none());
  expect(await capacity({ caller: { ...caller, organization: "other" } })).toEqual(Option.none());
  expect(await capacity({ connection: "missing" })).toEqual(Option.none());
  await allow("classify", "jev-other");
  expect(await capacity()).toEqual(Option.none());
  expect(requests).toEqual([]);
});

test("capacity enforces the provider's model format, connection reach and immutable grants", async () => {
  await granted([{ ...grantOf("classify"), immutableId: "jev-other" }]);
  expect(await capacity()).toEqual(Option.none());
  await granted([{ ...grantOf("classify"), immutableId: model }]);
  expect(await capacity()).toEqual(Option.some(available));
  await allow("classify", "*");
  expect(await capacity()).toEqual(Option.some(available));
  expect(await capacity({ id: "jev-other", model: "jev-other" })).toEqual(Option.none());
  await t.run(async ({ db }) => await db.patch((await stored(db))._id, { reach: ["*"] }));
  for (const id of ["", "*", "jev/latest", "jev latest"]) {
    expect(await capacity({ id, model: id })).toEqual(Option.none());
  }
  expect(requests).toEqual([]);
});

test("capacity distinguishes disabled classifiers from an expired connection", async () => {
  await allow("classify");
  await t.run(async ({ db }) => await db.patch((await stored(db))._id, { resources: [] }));
  expect(await capacity()).toEqual(Option.none());
  const endsAt = async (expiresAt: number) =>
    await t.run(async ({ db }) => {
      const row = await stored(db);
      await db.replace(row._id, { ...Struct.omit(row, ["resources"]), expiresAt });
    });
  await endsAt(0);
  expect(await capacity()).toEqual(Option.some({ available: false, windows: [] }));
  await endsAt(Date.now() + 600_000);
  expect(await capacity()).toEqual(Option.some(available));
  expect(requests).toEqual([]);
});

test("opens the sealed key only after the grant and sends one batch to TypeSafe", async () => {
  await allow("classify");
  const row = await t.run(async ({ db }) => await stored(db));
  expect(row).toMatchObject({ sealed: expect.stringMatching(/./), resources: [classifierResource] });
  expect(JSON.stringify(row)).not.toContain(key);

  expect(await classify()).toEqual({
    status: "classified",
    model: "jev-version",
    answers: { relevant: 0.97, route: { choice: "keep", confidence: 0.83, probabilities: { keep: 0.83, revise: 0.17 } } },
    inputTokens: 24,
    outputTokens: 2,
  });
  expect(requests).toHaveLength(1);
  const call = first(requests);
  expect({ url: call.url, method: call.method, redirect: call.redirect }).toEqual({
    url: "https://api.typesafe.ai/v1/systemone",
    method: "POST",
    redirect: "error",
  });
  const header = (name: string) => Option.fromNullOr(call.headers.get(name));
  expect(header("authorization")).toEqual(Option.some(`Bearer ${key}`));
  expect(header("content-type")).toEqual(Option.some("application/json"));
  expect(header("typesafe-danger-zone-long-context")).toEqual(Option.some("true"));
  expect(wire(await call.text())).toEqual({
    model,
    state,
    questions: { ...questions, relevant: { ...questions.relevant, type: "noul" } },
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
  await t.run(async ({ db }) => {
    const row = await stored(db);
    await db.replace(row._id, Struct.omit(row, ["resources"]));
  });
  expect(await classify("jev-other")).toMatchObject({ status: "refused" });
  expect(requests).toEqual([]);
  expect(await classify()).toMatchObject({ status: "classified" });
});

test("maps upstream outages without returning upstream body text", async () => {
  await allow("classify");
  for (const [status, text] of [
    [429, key],
    [503, key],
    [400, `Unknown model: ${key}`],
  ] as const) {
    classifyResponse = () => new Response(text, { status });
    const result = await classify();
    expect(result).toMatchObject({ status: "unavailable" });
    expect(JSON.stringify(result)).not.toContain(key);
  }
});

test("a refusal to classify, and a reply Jive can't read, say so without TypeSafe's words", async () => {
  await allow("classify");
  const { relevant, route } = fixture.answers;
  const INVALID = "TypeSafe returned an invalid answer for a classification question";
  for (const { answer, reason } of [
    { answer: () => new Response(key, { status: 422 }), reason: "TypeSafe refused classification (HTTP 422)" },
    { answer: () => new Response(key, { status: 302 }), reason: "TypeSafe refused classification (HTTP 302)" },
    { answer: () => new Response(`Bad input: ${key}`, { status: 400 }), reason: "TypeSafe refused classification (HTTP 400)" },
    { answer: () => new Response(key), reason: "TypeSafe returned an invalid response" },
    { answer: () => Response.json({ ...fixture, answers: { relevant: { type: "noul", noul: 1.5 }, route } }), reason: "TypeSafe returned an invalid response" },
    { answer: () => Response.json({ ...fixture, answers: { relevant } }), reason: INVALID },
    { answer: () => Response.json({ ...fixture, answers: { route } }), reason: INVALID },
    { answer: () => Response.json({ ...fixture, answers: { relevant: route, route } }), reason: INVALID },
    { answer: () => Response.json({ ...fixture, answers: { relevant, route: relevant } }), reason: INVALID },
    { answer: () => Response.json({ ...fixture, answers: { relevant, route: { ...route, choice: "drop" } } }), reason: INVALID },
    { answer: () => Response.json({ ...fixture, answers: { relevant, route: { ...route, probabilities: { keep: 1 } } } }), reason: INVALID },
    { answer: () => Response.json({ ...fixture, answers: { relevant, route: { ...route, probabilities: { keep: 0.8, drop: 0.2 } } } }), reason: INVALID },
    {
      answer: () => Response.json({ ...fixture, answers: { relevant, route: { ...route, probabilities: { ...route.probabilities, drop: 0 } } } }),
      reason: INVALID,
    },
  ]) {
    classifyResponse = answer;
    expect(await classify()).toEqual({ status: "refused", reason });
  }
});

test("a question named like a property every object has gets no answer it wasn't given", async () => {
  await allow("classify");
  classifyResponse = () => Response.json({ ...fixture, answers: {} });
  const named = Object.fromEntries([["toString", questions.relevant]]);
  expect(await action("classifiers:classify", { connection, caller, id: model, state, questions: named })).toEqual({
    status: "refused",
    reason: "TypeSafe returned an invalid answer for a classification question",
  });
});

test("TypeSafe out of reach leaves a classification unavailable", async () => {
  await allow("classify");
  classifyResponse = () => {
    throw new Error(key);
  };
  expect(await classify()).toEqual({ status: "unavailable", reason: "TypeSafe could not be reached" });
});

test("TypeSafe silent for 20 seconds leaves a classification unavailable", async () => {
  await allow("classify");
  const { promise: asked, resolve: ask } = Promise.withResolvers<void>();
  fetchSpy.mockImplementation(
    Object.assign(
      () => {
        ask();
        return new Promise<Response>(() => {});
      },
      { preconnect: () => {} },
    ),
  );
  jest.useFakeTimers();
  try {
    const answer = classify();
    await asked;
    jest.advanceTimersByTime(20_000);
    expect(await answer).toEqual({ status: "unavailable", reason: "TypeSafe did not respond in time" });
  } finally {
    jest.useRealTimers();
  }
});

test("a pinned grant allows only its model, asked for or answered", async () => {
  await granted([
    { ...grantOf("classify"), immutableId: "jev-other" },
    { ...grantOf("read"), immutableId: "jev-other" },
  ]);
  expect(await classify()).toEqual({ status: "refused", reason: "the grant is pinned to another model" });
  expect(await read()).toEqual({ status: "missing" });
  expect(requests).toEqual([]);
  await granted([{ ...grantOf("classify"), immutableId: model }]);
  expect(await classify()).toEqual({ status: "refused", reason: "TypeSafe answered with a model outside the grant" });
  classifyResponse = () => Response.json({ ...fixture, model });
  expect(await classify()).toMatchObject({ status: "classified", model });
});

test("models are read as TypeSafe lists them, and none can be changed", async () => {
  const list = () => action("classifiers:list", { connection, caller, parent: {} });
  await t.run(async ({ db }) => await db.patch((await stored(db))._id, { reach: ["*"] }));
  await allow("read", "*");
  expect(await list()).toEqual({ status: "listed", resources: [{ id: model }] });
  expect(await read()).toEqual({ status: "found", resource: { id: model } });
  modelsResponse = () => Response.json({ models: [{ name: "jev-other" }] });
  expect(await read()).toEqual({ status: "missing" });
  requests.length = 0;
  for (const [name, args] of Object.entries({ update: { id: model, changes: {} }, remove: { id: model } })) {
    expect(await action(`classifiers:${name}`, { connection, caller, ...args })).toEqual({ status: "refused", reason: "TypeSafe manages its own models" });
  }
  expect(requests).toEqual([]);
});

test.each(
  [
    { name: "an empty key", blob: "", asked: 0, reason: "connecting failed: TypeSafe refused the API key" },
    { name: "a key with a space", blob: "a key", asked: 0, reason: "connecting failed: TypeSafe refused the API key" },
    { name: "a key TypeSafe doesn't take", blob: key, answer: 401, asked: 1, reason: "connecting failed: TypeSafe refused the API key" },
    { name: "a key without permission", blob: key, answer: 403, asked: 1, reason: "connecting failed: TypeSafe refused the API key" },
    { name: "TypeSafe down", blob: key, answer: 503, asked: 1, reason: "connecting failed: TypeSafe model discovery is unavailable" },
  ].map((row) => ({ answer: 200, ...row })),
)("sign-in with $name is refused", async ({ blob, answer, asked, reason }) => {
  modelsResponse = () => Response.json({ models: [] }, { status: answer });
  expect(await connect({ blob })).toEqual({ status: "refused", reason });
  expect(requests).toHaveLength(asked);
});

test("a connection ends only once TypeSafe no longer takes its key", async () => {
  const disconnect = () => action("connection:disconnect", { connection, organization: caller.organization });
  expect(await disconnect()).toMatchObject({
    status: "refused",
    reason: expect.stringContaining("revoke the key in the TypeSafe console before disconnecting"),
  });
  modelsResponse = () => new Response("", { status: 503 });
  expect(await disconnect()).toMatchObject({ status: "refused" });
  modelsResponse = () => new Response("", { status: 401 });
  expect(await disconnect()).toEqual({ status: "disconnected" });
});

test("no job gets the key", async () => {
  await allow("classify");
  const job = { repository: { id: "r1", owner: "acme", name: "site" }, step: "deploy", ...wire('{"environment":null,"idToken":null}') };
  expect(await action("connection:issue", { connection, caller, grant: grantOf("classify"), job })).toEqual({
    status: "unavailable",
    reason: "TypeSafe classification runs through the connector",
  });
});

test("the gate refuses a well-formed reply that echoes the key", async () => {
  await allow("classify");
  classifyResponse = () => Response.json({ ...fixture, model: key });
  const result = await classify();
  expect(result).toMatchObject({ status: "refused" });
  expect(JSON.stringify(result)).not.toContain(key);
});

const Accounts = Schema.Array(Schema.Struct({ status: Schema.Unknown }));
const status = async () => first(Schema.decodeUnknownSync(Accounts)(await query("connection:forOrganization", { organization: caller.organization }))).status;
const read = () => action("classifiers:get", { connection, caller, id: model });
const allowBoth = () => granted([grantOf("read"), grantOf("classify")]);

test.each([
  {
    name: "a classification",
    refuse: () => {
      classifyResponse = () => new Response(key, { status: 401 });
    },
    call: () => classify(),
  },
  {
    name: "reading the models",
    refuse: () => {
      modelsResponse = () => new Response(key, { status: 401 });
    },
    call: read,
  },
])("the account's sign-in is expired once TypeSafe refuses the key on $name, until a new key is given", async ({ refuse, call }) => {
  await allowBoth();
  expect(await status()).toEqual({ _tag: "Connected" });
  refuse();
  const answer = await call();
  expect(answer).toMatchObject({ status: "refused", reason: expect.stringContaining("sign in again") });
  expect(JSON.stringify(answer)).not.toContain(key);
  expect(await status()).toEqual({ _tag: "SignInExpired" });
  modelsResponse = () => Response.json({ models: [{ name: model }] });
  await connect();
  expect(await status()).toEqual({ _tag: "Connected" });
});

test.each([403, 408, 429, 500, 529])("HTTP %i leaves the account connected", async (code) => {
  await allowBoth();
  classifyResponse = () => new Response("", { status: code });
  modelsResponse = () => new Response("", { status: code });
  expect(await classify()).toMatchObject({ status: code === 403 ? "refused" : "unavailable" });
  expect(await read()).toMatchObject({ status: "refused" });
  expect(await status()).toEqual({ _tag: "Connected" });
});
