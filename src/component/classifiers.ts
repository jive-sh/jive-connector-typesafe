import { v } from "convex/values";
import { Option } from "effect";
import { connection } from "jive-abstract-connector";
import { evaluateClassifierCapacity, parseClassifierCapacityTarget } from "../core/typesafe";
import { internal } from "./_generated/api";
import { query } from "./_generated/server";
import { connector } from "./connector";
import { classifierResource } from "./credential";

export const { create, get, list, update, remove, resolve, classify } = connector.resourceType("classifier");

/** Check whether the organization's connection reaches the model without opening the API key or calling TypeSafe. Answers null when refused. */
export const capacity = query({
  args: { connection, organization: v.string(), id: v.string(), model: v.string() },
  returns: v.union(
    v.object({
      available: v.boolean(),
      windows: v.array(v.object({ window: v.string(), remainingPercent: v.union(v.number(), v.null()) })),
    }),
    v.null(),
  ),
  handler: async (ctx, args): Promise<{ available: boolean; windows: [] } | void> => {
    const maybeTarget = parseClassifierCapacityTarget({ id: args.id, model: args.model });
    if (Option.isNone(maybeTarget)) return;
    const access = await ctx.runQuery(internal.connection.sealedOf, {
      connection: args.connection,
      organization: args.organization,
      checks: [{ resourceType: classifierResource.resourceType, reach: maybeTarget.value.reach }],
    });
    if (access.status !== "allowed") return;
    return evaluateClassifierCapacity({ maybeExpiresAt: Option.fromNullOr(access.connection.expiresAt), nowMs: Date.now() });
  },
});
