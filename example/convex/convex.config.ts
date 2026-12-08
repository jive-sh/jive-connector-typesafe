import { defineApp } from "convex/server";
import classifierTypesafe from "jive-connector-classifier-typesafe/convex.config.js";

const app = defineApp();
app.use(classifierTypesafe);

export default app;
