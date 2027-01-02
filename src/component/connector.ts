import { Option } from "effect";
import { defineConnector } from "jive-abstract-connector";
import { classifier } from "jive-resource-provider-classifier";
import { typeSafeApiUrlOf } from "../core/typesafe";
import { typeSafeSystem } from "./system";
import { DEFAULT_TIMEOUT } from "./typesafe";

/** Unset, TypeSafe itself. Tests name a fake on this machine; any other address must be HTTPS. */
const configured = typeSafeSystem({
  apiUrl: () => typeSafeApiUrlOf(Option.fromUndefinedOr(process.env["TYPESAFE_API_URL"])),
  timeout: DEFAULT_TIMEOUT,
});

/** The system's code is in system.ts; the functions are in connection.ts and one file per resource type. */
export const connector: ReturnType<typeof defineConnector<readonly [typeof classifier], string>> = defineConnector({
  providers: [classifier],
  system: configured,
  requireAccountActivation: () => false,
});
