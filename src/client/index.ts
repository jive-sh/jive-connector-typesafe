import type { ConnectorIdentity } from "jive-abstract-connector";

/** TypeSafe documents API keys. An organization can mount this connector before it has a credential import flow. */
export const typeSafeIdentity = {
  system: "typesafe",
  name: "TypeSafe",
  signIn: { _tag: "NotOffered" },
  reach: "account",
  passkeySites: [],
} as const satisfies ConnectorIdentity;
