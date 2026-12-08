/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";

/**
 * A utility for referencing a Convex component's exposed API.
 *
 * Useful when expecting a parameter like `components.myComponent`.
 * Usage:
 * ```ts
 * async function myFunction(ctx: QueryCtx, component: ComponentApi) {
 *   return ctx.runQuery(component.someFile.someQuery, { ...args });
 * }
 * ```
 */
export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    classifiers: {
      classify: FunctionReference<
        "action",
        "internal",
        {
          caller: { holder: string; organization: string };
          connection: string;
          id: string;
          questions: Record<
            string,
            | { instructions: string | Record<string, string>; type: "yesNo" }
            | {
                criteria: Record<string, string | null>;
                instructions: string;
                type: "choice";
              }
          >;
          state: any;
        },
        | {
            answers: Record<
              string,
              | number
              | {
                  choice: string;
                  confidence: number;
                  probabilities: Record<string, number>;
                }
            >;
            inputTokens: number;
            model: string;
            outputTokens: number;
            status: "classified";
          }
        | { reason: string; status: "unavailable" }
        | { reason: string; status: "refused" },
        Name
      >;
      create: FunctionReference<
        "action",
        "internal",
        {
          caller: { holder: string; organization: string };
          connection: string;
          spec: {};
        },
        | { resource: { id: string }; status: "ready" }
        | { retryAfterSeconds: number; status: "inProgress" }
        | { reason: string; status: "personNeeded"; url: string }
        | {
            passkeyId?: string;
            reason: string;
            rpId: string;
            status: "passkeyApproval";
            url: string;
          }
        | { reason: string; status: "refused" },
        Name
      >;
      get: FunctionReference<
        "action",
        "internal",
        {
          caller: { holder: string; organization: string };
          connection: string;
          id: string;
        },
        | { resource: { id: string }; status: "found" }
        | { status: "missing" }
        | { reason: string; status: "refused" },
        Name
      >;
      list: FunctionReference<
        "action",
        "internal",
        {
          caller: { holder: string; organization: string };
          connection: string;
          parent: {};
        },
        | { resources: Array<{ id: string }>; status: "listed" }
        | { reason: string; status: "refused" },
        Name
      >;
      remove: FunctionReference<
        "action",
        "internal",
        {
          caller: { holder: string; organization: string };
          connection: string;
          id: string;
        },
        | { status: "removed" }
        | { status: "missing" }
        | { reason: string; status: "personNeeded"; url: string }
        | { reason: string; status: "refused" },
        Name
      >;
      update: FunctionReference<
        "action",
        "internal",
        {
          caller: { holder: string; organization: string };
          changes: {};
          connection: string;
          id: string;
        },
        | { resource: { id: string }; status: "ready" }
        | { retryAfterSeconds: number; status: "inProgress" }
        | { reason: string; status: "personNeeded"; url: string }
        | {
            passkeyId?: string;
            reason: string;
            rpId: string;
            status: "passkeyApproval";
            url: string;
          }
        | { reason: string; status: "refused" }
        | { status: "missing" },
        Name
      >;
    };
    connection: {
      allow: FunctionReference<
        "mutation",
        "internal",
        {
          connection: string;
          grants: Array<{
            immutableId?: string;
            instance: string;
            permission: string;
            resourceType: string;
          }>;
          holder: string;
          organization: string;
        },
        null,
        Name
      >;
      connect: FunctionReference<
        "action",
        "internal",
        { blob: string; organization: string; reach: Array<string> },
        | {
            account: { id: string; name: string };
            connection: string;
            previousNotEnded?: string;
            status: "connected";
          }
        | { reason: string; status: "refused" },
        Name
      >;
      disconnect: FunctionReference<
        "action",
        "internal",
        {
          connection: string;
          forgetUnreadable?: boolean;
          organization: string;
        },
        | { notEnded?: string; status: "disconnected" }
        | { status: "missing" }
        | { reason: string; status: "refused" },
        Name
      >;
      forOrganization: FunctionReference<
        "query",
        "internal",
        { organization: string },
        Array<{
          account: { id: string; name: string };
          connection: string;
          expiresAt: number | null;
        }>,
        Name
      >;
      issue: FunctionReference<
        "action",
        "internal",
        {
          caller: { holder: string; organization: string };
          connection: string;
          grant: {
            immutableId?: string;
            instance: string;
            permission: string;
            resourceType: string;
          };
          job: {
            environment: string | null;
            idToken: string | null;
            repository: { id: string; name: string; owner: string };
            step: "context" | "build" | "deploy";
          };
        },
        | {
            expiresAt: number | null;
            status: "issued";
            variables: Record<string, string>;
          }
        | { reason: string; status: "unavailable" }
        | { reason: string; status: "refused" },
        Name
      >;
      ofOrganization: FunctionReference<
        "query",
        "internal",
        { organization: string },
        | { connection: string; status: "connected" }
        | { status: "missing" }
        | { reason: string; status: "refused" },
        Name
      >;
      status: FunctionReference<
        "query",
        "internal",
        { connection: string; organization: string },
        | {
            account: { id: string; name: string };
            expiresAt: number | null;
            status: "connected";
          }
        | { status: "missing" },
        Name
      >;
      types: FunctionReference<
        "query",
        "internal",
        {},
        Array<{ permissions: Array<string>; provider: string; type: string }>,
        Name
      >;
    };
  };
