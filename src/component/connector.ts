import { defineConnector } from "jive-abstract-connector";
import { classifier } from "jive-resource-provider-classifier";
import { system } from "./system";

/** The system's code is in system.ts; the functions are in connection.ts and one file per resource type. */
export const connector: ReturnType<typeof defineConnector<readonly [typeof classifier], ReturnType<typeof system.tokenOf>>> = defineConnector({
  providers: [classifier],
  system,
  requireAccountActivation: () => false,
});
