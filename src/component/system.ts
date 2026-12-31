import { type Duration, Effect, Option } from "effect";
import { signInExpired, type ConnectorSystem, type SystemError, type SystemFailure } from "jive-abstract-connector";
import { classifier } from "jive-resource-provider-classifier";
import { typeSafeIdentity } from "../client/index";
import { classifierResource, credentialFor } from "./credential";
import { classify, DEFAULT_TIMEOUT, failure, INVALID_KEY, models, TYPESAFE_API_URL } from "./typesafe";

const readOnly = () => Effect.succeed({ status: "refused" as const, reason: "TypeSafe manages its own models" });
export const acceptsId = (id: string, maybeImmutableIds: Option.Option<ReadonlyArray<string>>) =>
  !Option.exists(maybeImmutableIds, (immutableIds) => !immutableIds.includes(id));

/**
 * A connection's call. TypeSafe answers a missing or invalid key with HTTP 401, a key without permission with 403, and
 * load or an outage with 408, 429, 5xx or 529 (https://docs.typesafe.ai/api/errors), so only 401 ends the sign-in.
 */
const withKey = <A>(call: Effect.Effect<A, SystemFailure>): Effect.Effect<A, SystemError> =>
  Effect.mapError(call, (error) => (Option.contains(error.maybeCode, INVALID_KEY) ? signInExpired : error));

export interface TypeSafeSystemOptions {
  readonly apiUrl: () => string;
  readonly timeout: Duration.Input;
}

export const typeSafeSystem = ({ apiUrl, timeout }: TypeSafeSystemOptions): ConnectorSystem<readonly [typeof classifier], string> => ({
  system: typeSafeIdentity.system,
  credentialFor,
  legacyResources: [classifierResource],
  setupSteps: [],
  exchange: Effect.fn("TypeSafe.exchange")(function* ({ blob }) {
    if (!/^[!-~]+$/.test(blob)) return yield* Effect.fail(failure("TypeSafe requires an API key", Option.some("credential")));
    yield* models(blob, apiUrl(), timeout);
    // TypeSafe authenticates the key but has no account lookup. Fingerprint it for connector bookkeeping.
    const bytes = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(blob)));
    const id = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
    // The model list authenticates the key used by both documented endpoints.
    return {
      credential: { blob, maybeExpiresAt: Option.none(), refreshable: false },
      account: { id, name: "TypeSafe API key" },
      covers: [classifierResource],
    };
  }),
  end: ({ token }) =>
    models(token, apiUrl(), timeout).pipe(
      Effect.flatMap(() => Effect.fail(failure("revoke the key in the TypeSafe console before disconnecting"))),
      Effect.catch((error) => (Option.contains(error.maybeCode, INVALID_KEY) ? Effect.void : Effect.fail(error))),
    ),
  refresh: () => Effect.fail(failure("TypeSafe API keys do not refresh")),
  refusals: {
    credential: "TypeSafe refused the API key",
    invalidKey: "TypeSafe refused the API key",
    unavailable: "TypeSafe model discovery is unavailable",
  },
  tokenOf: (blob) => blob,
  secretsOf: (token) => [token],
  issue: () => Effect.succeed({ status: "unavailable", reason: "TypeSafe classification runs through the connector" }),
  resources: {
    classifier: {
      create: readOnly,
      update: readOnly,
      remove: readOnly,
      list: ({ token, maybeImmutableIds }) =>
        Effect.map(withKey(models(token, apiUrl(), timeout)), (available) => available.filter(({ id }) => acceptsId(id, maybeImmutableIds))),
      get: Effect.fn("TypeSafe.getModel")(function* ({ token, id, maybeImmutableIds }) {
        if (!acceptsId(id, maybeImmutableIds)) return { status: "missing" as const };
        const available = yield* withKey(models(token, apiUrl(), timeout));
        return available.some((model) => model.id === id) ? { status: "found" as const, resource: { id } } : { status: "missing" as const };
      }),
      classify: Effect.fn("TypeSafe.classifyModel")(function* (input) {
        if (!acceptsId(input.id, input.maybeImmutableIds)) return yield* Effect.fail(failure("the grant is pinned to another model"));
        const result = yield* withKey(classify({ ...input, apiUrl: apiUrl(), timeout }));
        if (result.status === "classified" && !acceptsId(result.model, input.maybeImmutableIds)) {
          return yield* Effect.fail(failure("TypeSafe answered with a model outside the grant"));
        }
        return result;
      }),
    },
  },
});

export const system: ConnectorSystem<readonly [typeof classifier], string> = typeSafeSystem({
  apiUrl: () => TYPESAFE_API_URL,
  timeout: DEFAULT_TIMEOUT,
});
