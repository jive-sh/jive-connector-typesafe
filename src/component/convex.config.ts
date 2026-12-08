import { defineComponent } from "convex/server";
import { v } from "convex/values";

export default defineComponent("classifierTypesafe", {
  env: { CONNECTION_KEY: v.optional(v.string()) },
});
