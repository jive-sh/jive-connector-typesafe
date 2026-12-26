import { v } from "convex/values";
import { Option } from "effect";
import { caller, connection } from "jive-abstract-connector";
import { classifier } from "jive-resource-provider-classifier";
import { internal } from "./_generated/api";
import { query } from "./_generated/server";
import { connector } from "./connector";
import { classifierResource } from "./credential";
import { acceptsId } from "./system";

export const { create, get, list, update, remove, classify } = connector.resourceType("classifier");

/** Check the bound model's classify grant without opening the API key or calling TypeSafe. Answers null without one. */
export const capacity = query({
  args: { connection, caller, id: v.string(), model: v.string() },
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
    const maybeParsed = type.id.parseId(args.id);
    if (Option.isNone(maybeParsed)) return;
    const parsed = maybeParsed.value;
    const access = await ctx.runQuery(internal.connection.authorized, {
      connection: args.connection,
      caller: args.caller,
      grant: {
        resourceType: classifierResource.resourceType,
        instance: parsed.id,
        permission: type.operations.classify.requires,
      },
      names: "resource",
      reach: parsed.reach,
    });
    if (access.status !== "allowed" || !acceptsId(parsed.id, Option.fromNullOr(access.immutableIds))) return;
    const isOver = Option.exists(Option.fromNullOr(access.connection.expiresAt), (expiresAt) => expiresAt <= Date.now());
    return { available: !isOver, windows: [] };
  },
});
