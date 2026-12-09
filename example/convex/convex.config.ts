import { defineApp } from "convex/server";
import typesafe from "jive-connector-typesafe/convex.config.js";

const app = defineApp();
app.use(typesafe);

export default app;
