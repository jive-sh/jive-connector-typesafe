import { Effect } from "effect";
import type { ConnectorSystem } from "jive-abstract-connector";
import { classifier } from "jive-abstract-resource-provider-classifier";
import { typeSafeIdentity } from "../client/index";
import { classifierResource, credentialFor } from "./credential";
import { classify, failure, models } from "./typesafe";

const readOnly = () => Effect.succeed({ status: "refused" as const, reason: "TypeSafe manages its own models" });
export const acceptsId = (id: string, immutableIds: ReadonlyArray<string> | null) => immutableIds === null || immutableIds.includes(id);

export const system: ConnectorSystem<readonly [typeof classifier], string> = {
  system: typeSafeIdentity.system,
  credentialFor,
  legacyResources: [classifierResource],
  exchange: Effect.fn("TypeSafe.exchange")(function* ({ blob }) {
    if (!/^[!-~]+$/.test(blob)) return yield* Effect.fail(failure("TypeSafe requires an API key", "credential"));
    yield* models(blob);
    // TypeSafe authenticates the key but has no account lookup. Fingerprint it for connector bookkeeping.
    const bytes = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(blob)));
    const id = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
    // The model list authenticates the key used by both documented endpoints.
    return {
      credential: { blob, expiresAt: null, refreshable: false },
      account: { id, name: "TypeSafe API key" },
      covers: [classifierResource],
    };
  }),
  end: ({ token }) => models(token).pipe(
    Effect.flatMap(() => Effect.fail(failure("revoke the key in the TypeSafe console before disconnecting"))),
    Effect.catch((error) => error.code === "invalidKey" ? Effect.void : Effect.fail(error)),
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
      list: ({ token, immutableIds }) => Effect.map(models(token), (available) => available.filter(({ id }) => acceptsId(id, immutableIds))),
      get: Effect.fn("TypeSafe.getModel")(function* ({ token, id, immutableIds }) {
        if (!acceptsId(id, immutableIds)) return { status: "missing" as const };
        const available = yield* models(token);
        return available.some((model) => model.id === id)
          ? { status: "found" as const, resource: { id } }
          : { status: "missing" as const };
      }),
      classify: Effect.fn("TypeSafe.classifyModel")(function* (input) {
        if (!acceptsId(input.id, input.immutableIds)) return yield* Effect.fail(failure("the grant is pinned to another model"));
        const result = yield* classify(input);
        if (result.status === "classified" && !acceptsId(result.model, input.immutableIds)) {
          return yield* Effect.fail(failure("TypeSafe answered with a model outside the grant"));
        }
        return result;
      }),
    },
  },
};
