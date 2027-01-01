import { v } from "convex/values";
import { Option } from "effect";
import { connection, isSafeId } from "jive-abstract-connector";
import { classifier } from "jive-resource-provider-classifier";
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
    if (args.id !== args.model) return;
    const type = classifier.resourceTypes.classifier;
    const maybeParsed = Option.filter(type.id.parseId(args.id), isSafeId);
    if (Option.isNone(maybeParsed)) return;
    const parsed = maybeParsed.value;
    const access = await ctx.runQuery(internal.connection.sealedOf, {
      connection: args.connection,
      organization: args.organization,
      checks: [{ resourceType: classifierResource.resourceType, reach: parsed.reach }],
    });
    if (access.status !== "allowed") return;
    const isOver = Option.exists(Option.fromNullOr(access.connection.expiresAt), (expiresAt) => expiresAt <= Date.now());
    return { available: !isOver, windows: [] };
  },
});
