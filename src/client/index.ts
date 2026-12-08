import type { ConnectorIdentity } from "jive-abstract-connector";

/** TypeSafe documents API keys. An organization can mount this connector before it has a credential import flow. */
export const typeSafeIdentity = {
  system: "typesafe",
  name: "TypeSafe",
  connect: null,
} as const satisfies ConnectorIdentity;
