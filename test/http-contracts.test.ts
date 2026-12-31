import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { makeFunctionReference } from "convex/server";
import { convexTest, type TestConvex } from "convex-test";
import { Array as Arr, Option, Record as Rec, Schema } from "effect";
import { defineConnector } from "jive-abstract-connector";
import { classifier } from "jive-resource-provider-classifier";
import type { DatabaseReader } from "../src/component/_generated/server";
import { classifierResource, credentialFor } from "../src/component/credential";
import schema from "../src/component/schema";
import { typeSafeSystem } from "../src/component/system";
import { API_KEY, FakeTypeSafe, LEAK, MODEL, defaultClassificationFixture, wire } from "./fake-typesafe";

/**
 * Real `127.0.0.1` loopback HTTP contract tests for `jive-connector-typesafe`:
 * - Sign-in (`GET /v1/models`), header & method verification, credential validation, HTTPS/loopback URL enforcement, and disconnect lifecycle
 * - Model discovery (`classifiers:list`, `classifiers:get`), batched classification (`POST /v1/systemone`), pinned `immutableId`, and zero-HTTP local guards
 * - HTTP error handling (`400`, `401`, `403`, `408`, `422`, `429`, `500`, `502`, `503`, `529`), redirect refusal (`302`), bad bodies, and scrubbing
 * - Real TCP connection-refused and real loopback timeout cancellation
 */

const modules = {
  "/convex/_generated/api.js": async () => ({}),
  "/convex/connection.ts": () => import("../src/component/connection"),
  "/convex/classifiers.ts": () => import("../src/component/classifiers"),
};
const ENVIRONMENT = ["CONNECTION_KEY", "TYPESAFE_API_URL"] as const;
const savedEnvironment = ENVIRONMENT.map((name) => ({ name, maybeValue: Option.fromUndefinedOr(process.env[name]) }));

const ORG = "example";
const CALLER = { holder: "workflow:typesafe-contracts", organization: ORG };
type Args = Record<string, unknown>;

const first = <A>(list: ReadonlyArray<A>): A => Option.getOrThrow(Arr.head(list));
const connectedAs = (answer: unknown): string =>
  Schema.decodeUnknownSync(Schema.Struct({ status: Schema.Literal("connected"), connection: Schema.String }))(answer).connection;
const Accounts = Schema.Array(Schema.Struct({ status: Schema.Unknown }));

const QUESTIONS = {
  relevant: { type: "yesNo", instructions: { question: "Does it apply?" } },
  route: { type: "choice", instructions: "Where should this go?", criteria: wire('{"keep":null,"revise":"Needs edits"}') },
};
const STATE = { text: "Use the documented API." };

let fake: FakeTypeSafe;
let t: TestConvex<typeof schema>;
let connection: string;

const action = (name: string, args: Args) => t.action(makeFunctionReference<"action", Args, unknown>(name), args);
const query = (name: string, args: Args) => t.query(makeFunctionReference<"query", Args, unknown>(name), args);
const grantOf = (permission: "read" | "classify", instance = MODEL) => ({ resourceType: "classifier", instance, permission });
const granted = (grants: ReadonlyArray<Args>) =>
  t.mutation(makeFunctionReference<"mutation", Args, unknown>("connection:allow"), { connection, ...CALLER, grants: [...grants] });
const allow = (permission: "read" | "classify", instance = MODEL) => granted([grantOf(permission, instance)]);
const connect = (changes: Args = {}) =>
  action("connection:connect", {
    organization: ORG,
    reach: [MODEL],
    blob: API_KEY,
    requested: [classifierResource],
    ...changes,
  });
const classify = (id = MODEL, overrides: Args = {}) =>
  action("classifiers:classify", { connection, caller: CALLER, id, state: STATE, questions: QUESTIONS, ...overrides });
const getModel = (id = MODEL) => action("classifiers:get", { connection, caller: CALLER, id });
const listModels = () => action("classifiers:list", { connection, caller: CALLER, parent: {} });
const accountStatus = async () => first(Schema.decodeUnknownSync(Accounts)(await query("connection:forOrganization", { organization: ORG }))).status;
const stored = async (db: DatabaseReader) => Option.getOrThrow(Option.fromNullOr(await db.query("connections").withIndex("by_creation_time").unique()));

const restoreEnvironment = () => {
  for (const { name, maybeValue } of savedEnvironment) {
    if (Option.isNone(maybeValue)) delete process.env[name];
    else process.env[name] = maybeValue.value;
  }
};

beforeEach(async () => {
  fake = new FakeTypeSafe();
  for (const name of ENVIRONMENT) delete process.env[name];
  process.env["CONNECTION_KEY"] = `1:${btoa(String.fromCharCode(...new Uint8Array(32).fill(11)))}`;
  process.env["TYPESAFE_API_URL"] = fake.address;
  t = convexTest(schema, modules);
  const result = await connect();
  connection = connectedAs(result);
  expect(JSON.stringify(result)).not.toContain(API_KEY);
  expect(fake.seen).toHaveLength(1);
  const signInCall = first(fake.seen);
  expect(signInCall.method).toBe("GET");
  expect(signInCall.path).toBe("/v1/models");
  expect(Rec.get(signInCall.headers, "authorization")).toEqual(Option.some(`Bearer ${API_KEY}`));
  expect(Rec.get(signInCall.headers, "content-type")).toEqual(Option.none());
  expect(Rec.get(signInCall.headers, "typesafe-danger-zone-long-context")).toEqual(Option.none());
  fake.seen = [];
});

afterEach(async () => {
  await fake.stop();
  restoreEnvironment();
});

describe("sign-in, URL validation, and disconnect wire contracts", () => {
  test("validates schema and credential plan, rejects invalid keys locally, and seals the key on connect", async () => {
    const plan = credentialFor({ requested: [classifierResource] });
    expect(await query("connection:request", { requested: [classifierResource] })).toMatchObject(plan);
    expect(await connect({ requested: [] })).toMatchObject({ status: "refused" });

    for (const badKey of ["", "key with space", "key\r\nX-Injected: 1", "key-non-ascii-\u00e9"]) {
      expect(await connect({ blob: badKey })).toEqual({ status: "refused", reason: "connecting failed: TypeSafe refused the API key" });
    }
    expect(fake.seen).toEqual([]);

    const row = await t.run(async ({ db }) => await stored(db));
    expect(row).toMatchObject({ sealed: expect.stringMatching(/./), resources: [classifierResource] });
    expect(JSON.stringify(row)).not.toContain(API_KEY);
  });

  test("refuses connect on upstream 401, 403, 503, and malformed 200 JSON without leaking body text or key", async () => {
    for (const { answer, reason } of [
      { answer: () => Response.json({ error: `${LEAK} ${API_KEY}` }, { status: 401 }), reason: "connecting failed: TypeSafe refused the API key" },
      { answer: () => Response.json({ error: `${LEAK} ${API_KEY}` }, { status: 403 }), reason: "connecting failed: TypeSafe refused the API key" },
      { answer: () => Response.json({ error: `${LEAK} ${API_KEY}` }, { status: 503 }), reason: "connecting failed: TypeSafe model discovery is unavailable" },
      { answer: () => new Response(`<html>${LEAK} ${API_KEY}</html>`, { status: 200 }), reason: "connecting failed" },
      { answer: () => Response.json({ models: [{ wrong: MODEL }] }, { status: 200 }), reason: "connecting failed" },
    ]) {
      fake.answers.set("GET /v1/models", answer);
      const result = await connect();
      expect(result).toEqual({ status: "refused", reason });
      expect(JSON.stringify(result)).not.toContain(API_KEY);
      expect(JSON.stringify(result)).not.toContain(LEAK);
    }
  });

  test("refuses non-HTTPS non-loopback TYPESAFE_API_URL before sending any HTTP request", async () => {
    await allow("classify");
    for (const badUrl of ["http://api.typesafe.ai/v1", "http://127.0.0.1.evil.example/v1", "ftp://127.0.0.1:9999/v1", "not-a-valid-url"]) {
      process.env["TYPESAFE_API_URL"] = badUrl;
      expect(await connect()).toEqual({ status: "refused", reason: "connecting failed: TypeSafe model discovery is unavailable" });
      expect(await classify()).toEqual({ status: "unavailable", reason: "TypeSafe's address isn't HTTPS, so nothing was sent" });
    }
    expect(fake.seen).toEqual([]);
  });

  test("disconnects only after TypeSafe rejects the revoked key with 401", async () => {
    const disconnect = () => action("connection:disconnect", { connection, organization: ORG });

    const stillActive = await disconnect();
    expect(stillActive).toMatchObject({
      status: "refused",
      reason: expect.stringContaining("revoke the key in the TypeSafe console before disconnecting"),
    });
    expect(fake.sent("GET", "/v1/models")).toHaveLength(1);

    for (const status of [403, 503]) {
      fake.answers.set("GET /v1/models", () => Response.json({ error: `${LEAK} ${API_KEY}` }, { status }));
      const refused = await disconnect();
      expect(refused).toMatchObject({ status: "refused" });
      expect(JSON.stringify(refused)).not.toContain(API_KEY);
      expect(JSON.stringify(refused)).not.toContain(LEAK);
    }

    fake.answers.delete("GET /v1/models");
    fake.validKeys.delete(API_KEY);
    expect(await disconnect()).toEqual({ status: "disconnected" });
  });
});

describe("classifier discovery, classification batching, and authorization contracts", () => {
  test("sends exact POST /v1/systemone headers and JSON body over loopback and decodes batched answers", async () => {
    await allow("classify");
    const result = await classify();
    expect(result).toEqual({
      status: "classified",
      model: "jev-version",
      answers: {
        relevant: 0.97,
        route: { choice: "keep", confidence: 0.83, probabilities: { keep: 0.83, revise: 0.17 } },
      },
      inputTokens: 24,
      outputTokens: 2,
    });

    expect(fake.seen).toHaveLength(1);
    const call = first(fake.seen);
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/v1/systemone");
    expect(Rec.get(call.headers, "authorization")).toEqual(Option.some(`Bearer ${API_KEY}`));
    expect(Rec.get(call.headers, "content-type")).toEqual(Option.some("application/json"));
    expect(Rec.get(call.headers, "typesafe-danger-zone-long-context")).toEqual(Option.some("true"));
    expect(wire(call.rawBody)).toEqual({
      model: MODEL,
      state: STATE,
      questions: { ...QUESTIONS, relevant: { ...QUESTIONS.relevant, type: "noul" } },
    });
  });

  test("lists and gets models over GET /v1/models, enforces pinned immutableId, and keeps mutations read-only", async () => {
    fake.models = [MODEL, "jev-other"];
    await t.run(async ({ db }) => await db.patch((await stored(db))._id, { reach: ["*"] }));
    await allow("read", "*");

    expect(await listModels()).toEqual({ status: "listed", resources: [{ id: MODEL }, { id: "jev-other" }] });
    expect(await getModel(MODEL)).toEqual({ status: "found", resource: { id: MODEL } });
    expect(await getModel("jev-missing")).toEqual({ status: "missing" });
    expect(fake.sent("GET", "/v1/models")).toHaveLength(3);

    // Pinned grants restrict list/get/classify without extra HTTP on mismatched ids, and validate returned model.
    fake.seen = [];
    await granted([
      { ...grantOf("read"), immutableId: "jev-other" },
      { ...grantOf("classify"), immutableId: "jev-other" },
    ]);
    expect(await getModel(MODEL)).toEqual({ status: "missing" });
    expect(await classify(MODEL)).toEqual({ status: "refused", reason: "the grant is pinned to another model" });
    expect(fake.seen).toEqual([]);

    await granted([{ ...grantOf("classify"), immutableId: MODEL }]);
    expect(await classify(MODEL)).toEqual({ status: "refused", reason: "TypeSafe answered with a model outside the grant" });
    fake.classificationFixture = defaultClassificationFixture(MODEL);
    expect(await classify(MODEL)).toMatchObject({ status: "classified", model: MODEL });

    // Read-only mutations, local capacity query, and connection:issue make zero HTTP requests.
    fake.seen = [];
    expect(await action("classifiers:create", { connection, caller: CALLER, spec: {} })).toMatchObject({ status: "refused" });
    expect(await action("classifiers:update", { connection, caller: CALLER, id: MODEL, changes: {} })).toMatchObject({ status: "refused" });
    expect(await action("classifiers:remove", { connection, caller: CALLER, id: MODEL })).toMatchObject({ status: "refused" });
    expect(await query("classifiers:capacity", { connection, caller: CALLER, id: MODEL, model: MODEL })).toEqual({ available: true, windows: [] });
    const job = { repository: { id: "r1", owner: "acme", name: "site" }, step: "deploy", ...wire('{"environment":null,"idToken":null}') };
    expect(await action("connection:issue", { connection, caller: CALLER, grant: grantOf("classify"), job })).toEqual({
      status: "unavailable",
      reason: "TypeSafe classification runs through the connector",
    });
    expect(fake.seen).toEqual([]);
  });

  test("gates read-only grants and out-of-reach models before making any HTTP call", async () => {
    await allow("read");
    expect(await classify()).toMatchObject({ status: "refused" });
    await allow("classify", "*");
    expect(await classify("jev-other")).toMatchObject({ status: "refused" });
    expect(fake.seen).toEqual([]);
  });
});

describe("HTTP error handling, redirects, network failures, timeouts, and credential scrubbing", () => {
  test("maps transient upstream failures and unknown-model 400s to unavailable without leaking secrets or expiring sign-in", async () => {
    await allow("classify");
    for (const status of [408, 429, 500, 502, 503, 529]) {
      fake.answers.set("POST /v1/systemone", () => new Response(`${LEAK} ${API_KEY}`, { status }));
      const result = await classify();
      expect(result).toEqual({ status: "unavailable", reason: `TypeSafe classification is unavailable (HTTP ${status})` });
      expect(JSON.stringify(result)).not.toContain(API_KEY);
      expect(JSON.stringify(result)).not.toContain(LEAK);
      expect(await accountStatus()).toEqual({ _tag: "Connected" });
    }

    fake.answers.set("POST /v1/systemone", () => Response.json({ error: `Unknown model: ${MODEL} (${API_KEY})` }, { status: 400 }));
    const unknownModel = await classify();
    expect(unknownModel).toEqual({ status: "unavailable", reason: "the requested model is currently unavailable from TypeSafe" });
    expect(JSON.stringify(unknownModel)).not.toContain(API_KEY);
    expect(await accountStatus()).toEqual({ _tag: "Connected" });
  });

  test("maps non-transient refusals and invalid 200 replies without leaking upstream text or expiring sign-in", async () => {
    await allow("classify");
    const INVALID_ANSWER = "TypeSafe returned an invalid answer for a classification question";
    const INVALID_RESPONSE = "TypeSafe returned an invalid response";
    const base = defaultClassificationFixture();
    const { relevant, route } = base.answers;

    for (const { answer, reason } of [
      { answer: () => new Response(`${LEAK} ${API_KEY}`, { status: 400 }), reason: "TypeSafe refused classification (HTTP 400)" },
      { answer: () => new Response(`${LEAK} ${API_KEY}`, { status: 403 }), reason: "TypeSafe refused classification (HTTP 403)" },
      { answer: () => new Response(`${LEAK} ${API_KEY}`, { status: 422 }), reason: "TypeSafe refused classification (HTTP 422)" },
      { answer: () => new Response(`<html>${LEAK} ${API_KEY}</html>`, { status: 200 }), reason: INVALID_RESPONSE },
      { answer: () => Response.json({ ...base, answers: { relevant: { type: "noul", noul: 1.5 }, route } }), reason: INVALID_RESPONSE },
      { answer: () => Response.json({ ...base, answers: { relevant: { type: "noul", noul: -0.1 }, route } }), reason: INVALID_RESPONSE },
      { answer: () => Response.json({ ...base, answers: { relevant } }), reason: INVALID_ANSWER },
      { answer: () => Response.json({ ...base, answers: { relevant: route, route } }), reason: INVALID_ANSWER },
      { answer: () => Response.json({ ...base, answers: { relevant, route: { ...route, choice: "drop" } } }), reason: INVALID_ANSWER },
      { answer: () => Response.json({ ...base, answers: { relevant, route: { ...route, probabilities: { keep: 1 } } } }), reason: INVALID_ANSWER },
    ]) {
      fake.answers.set("POST /v1/systemone", answer);
      const result = await classify();
      expect(result).toEqual({ status: "refused", reason });
      expect(JSON.stringify(result)).not.toContain(API_KEY);
      expect(JSON.stringify(result)).not.toContain(LEAK);
      expect(await accountStatus()).toEqual({ _tag: "Connected" });
    }

    // Prototype property names cannot satisfy missing answer lookups.
    fake.answers.set("POST /v1/systemone", () => Response.json({ ...base, answers: {} }));
    expect(await classify(MODEL, { questions: Object.fromEntries([["toString", QUESTIONS.relevant]]) })).toEqual({
      status: "refused",
      reason: INVALID_ANSWER,
    });
  });

  test("refuses a well-formed 200 classification response that echoes the API key", async () => {
    await allow("classify");
    fake.classificationFixture = defaultClassificationFixture(API_KEY);
    const result = await classify();
    expect(result).toMatchObject({ status: "refused" });
    expect(JSON.stringify(result)).not.toContain(API_KEY);
  });

  test("transitions account status to SignInExpired on HTTP 401 across classify, list, and get until reconnected", async () => {
    await t.run(async ({ db }) => await db.patch((await stored(db))._id, { reach: ["*"] }));
    await granted([grantOf("read", "*"), grantOf("classify")]);

    for (const call of [() => classify(), () => getModel(), () => listModels()]) {
      fake.validKeys.delete(API_KEY);
      const refused = await call();
      expect(refused).toMatchObject({ status: "refused", reason: expect.stringContaining("sign in again") });
      expect(JSON.stringify(refused)).not.toContain(API_KEY);
      expect(JSON.stringify(refused)).not.toContain(LEAK);
      expect(await accountStatus()).toEqual({ _tag: "SignInExpired" });

      fake.validKeys.add(API_KEY);
      await connect({ reach: ["*"] });
      expect(await accountStatus()).toEqual({ _tag: "Connected" });
    }
  });

  test("never follows HTTP 302 redirects or forwards the bearer key to a redirect target", async () => {
    await t.run(async ({ db }) => await db.patch((await stored(db))._id, { reach: ["*"] }));
    await granted([grantOf("read", "*"), grantOf("classify")]);
    const redirectedRequests: Array<string> = [];
    const target = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        redirectedRequests.push(`${request.method} ${new URL(request.url).pathname}`);
        return Response.json(defaultClassificationFixture());
      },
    });
    try {
      fake.maybeEveryCall = Option.some(() => new Response(LEAK, { status: 302, headers: { location: `${target.url.origin}/stolen` } }));
      const classified = await classify();
      expect(classified).toEqual({ status: "unavailable", reason: "TypeSafe could not be reached" });
      expect(JSON.stringify(classified)).not.toContain(API_KEY);

      const listed = await listModels();
      expect(listed).toEqual({ status: "refused", reason: "TypeSafe could not be reached" });
      expect(JSON.stringify(listed)).not.toContain(API_KEY);

      expect(fake.sent("POST", "/v1/systemone")).toHaveLength(1);
      expect(fake.sent("GET", "/v1/models")).toHaveLength(1);
      expect(redirectedRequests).toEqual([]);
      expect(await accountStatus()).toEqual({ _tag: "Connected" });
    } finally {
      await target.stop(true);
    }
  });

  test("reports unreachable when the loopback port refuses TCP connections", async () => {
    await t.run(async ({ db }) => await db.patch((await stored(db))._id, { reach: ["*"] }));
    await granted([grantOf("read", "*"), grantOf("classify")]);
    const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const closedUrl = `${closed.url.origin}/v1`;
    await closed.stop(true);
    process.env["TYPESAFE_API_URL"] = closedUrl;

    const classified = await classify();
    expect(classified).toEqual({ status: "unavailable", reason: "TypeSafe could not be reached" });
    expect(JSON.stringify(classified)).not.toContain(API_KEY);

    const listed = await listModels();
    expect(listed).toEqual({ status: "refused", reason: "TypeSafe could not be reached" });
    expect(JSON.stringify(listed)).not.toContain(API_KEY);
    expect(await accountStatus()).toEqual({ _tag: "Connected" });
  });

  test("times out a hanging loopback request and aborts without leaking credentials", async () => {
    const shortConnector = defineConnector({
      providers: [classifier],
      system: typeSafeSystem({ apiUrl: () => fake.address, timeout: "120 millis" }),
      requireAccountActivation: () => false,
    });
    const localT = convexTest(schema, {
      "/convex/_generated/api.js": async () => ({}),
      "/convex/connection.ts": async () => shortConnector.connection,
      "/convex/classifiers.ts": async () => shortConnector.resourceType("classifier"),
    });
    const localConn = connectedAs(
      await localT.action(makeFunctionReference<"action", Args, unknown>("connection:connect"), {
        organization: ORG,
        reach: [MODEL],
        blob: API_KEY,
        requested: [classifierResource],
      }),
    );
    await localT.mutation(makeFunctionReference<"mutation", Args, unknown>("connection:allow"), {
      connection: localConn,
      ...CALLER,
      grants: [grantOf("classify")],
    });

    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    fake.answers.set("POST /v1/systemone", async () => {
      await hold;
      return Response.json(defaultClassificationFixture());
    });
    try {
      const result = await localT.action(makeFunctionReference<"action", Args, unknown>("classifiers:classify"), {
        connection: localConn,
        caller: CALLER,
        id: MODEL,
        state: STATE,
        questions: QUESTIONS,
      });
      expect(result).toEqual({ status: "unavailable", reason: "TypeSafe did not respond in time" });
      expect(JSON.stringify(result)).not.toContain(API_KEY);
    } finally {
      release();
    }
  });
});
