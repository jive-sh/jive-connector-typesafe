import type { ResourceTypeRef, SystemRequest } from "jive-abstract-connector";

export type RequestedResource = ResourceTypeRef;

export interface CredentialPlan {
  readonly request: SystemRequest;
  readonly warning: string;
}

export const classifierResource = { provider: "classifier", resourceType: "classifier" } as const satisfies RequestedResource;

/**
 * TypeSafe's quickstart documents one API key for System One, with no scope selector. The model-list endpoint
 * uses the same bearer authentication. The connector abstract checks `requested` against its offers.
 */
export const credentialFor = (_input: { readonly requested: ReadonlyArray<RequestedResource> }): CredentialPlan => ({
  request: { scopes: [], parameters: { credential: "apiKey" } },
  warning:
    "TypeSafe API keys have no scopes, so this key can list every model on your TypeSafe account and run " +
    "classifications billed to it. It works until you delete it on the API Keys page of the TypeSafe console.",
});
