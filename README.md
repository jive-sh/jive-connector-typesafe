# jive-connector-typesafe

The Jive connector for [TypeSafe AI](https://typesafe.ai) accounts. With one TypeSafe API key, an organization's
workflows can ask TypeSafe System One models, such as Jev, to classify text: yes-or-no questions and choices among
labels, several in one call.

The connector is a Convex component that an organization's Jive server mounts. It keeps the API key sealed inside the
component, so a workflow never sees it. The component checks `classify` permission on the selected model and
refuses an answer that would echo the key back. Every classifier connector implements the
`classifier` provider from `jive-resource-provider-classifier`, so a workflow step asks a classifier the same way
whichever system serves it.

## Install

Add the dependency and mount the component in the server's `convex.config.ts`:

```sh
bun add jive-connector-typesafe
```

```ts
import { defineApp } from "convex/server";
import { v } from "convex/values";
import typesafe from "jive-connector-typesafe/convex.config.js";

const app = defineApp({ env: { CONNECTION_KEY: v.optional(v.string()) } });
app.use(typesafe, { name: "classifierTypesafe", env: { CONNECTION_KEY: app.env.CONNECTION_KEY } });

export default app;
```

The component is named `classifierTypesafe`, which is also its mount name when `name` is left out. Pass the server's
`CONNECTION_KEY` in the component's environment: the component seals the API key with it. An organization lists the
connector with its exported identity, `typeSafeIdentity` from `jive-connector-typesafe`.

## Signing in: requested resources

The new-session selection starts unchecked. Checking a resource type requests every permission it declares.
`connection.request({ requested })` previews the credential and its access before sign-in. When the page passes
`replacing`, Jive reads the earlier connection and adds the names of resources the new sign-in would drop.

| Provider | Resource type | Permissions | TypeSafe credential |
| --- | --- | --- | --- |
| `classifier` | `classifier` (Classifiers) | `read` (list and get models), `classify` | An API key |

TypeSafe documents the same bearer API key for listing account models and running System One, with no documented
scope selector. Selecting Classifiers requests `{ scopes: [], parameters: { credential: "apiKey" } }`. See the
[quickstart](https://docs.typesafe.ai/introduction/quickstart) and [model listing](https://docs.typesafe.ai/api/list-models).

> TypeSafe API keys have no scopes, so this key can list every model on your TypeSafe account and run classifications
> billed to it. It works until you delete it on the API Keys page of the TypeSafe console.

When the installing server supplies a key and selects Classifiers, `connection.connect` checks the key by listing
models (`GET /v1/models`) before sealing it. The connector identity currently declares no interactive sign-in flow.
TypeSafe's API documents no way to revoke a key, so disconnecting refuses while the key still works: delete it in the
[TypeSafe console](https://console.typesafe.ai/keys) first, and the component then forgets the connection and its
grants.

## Account status

`connection.forOrganization` answers each account's `status`: `Connected` or `SignInExpired`. The key counts as expired when TypeSafe answers a call with HTTP 401 ([TypeSafe's errors](https://docs.typesafe.ai/api/errors)). The person signs in again to clear it. A missing permission (403), a rate limit or load (408, 429, 529), an outage or a timeout changes nothing. The status changes when a call finds out: nothing asks TypeSafe on a schedule.

## Using it from a workflow

The account owner authorizes access with an API key that covers all models on the account. A workflow declares
a named `classifier` with `classify` permission. The workflow's organization binds that name to one model, such
as `jev-latest`, on its own TypeSafe connector.

### Check access before choosing a model

The organization server authorizes callers before invoking the connector, and can check connection access with a
read-only Convex query. Pass the organization, the connection ID issued by this component, and the model selected by
the workflow.

```ts
const capacity = await ctx.runQuery(components.classifierTypesafe.classifiers.capacity, {
  connection,
  organization,
  id: binding.instance,
  model: "jev-latest",
});
```

The model must match the bound instance exactly. The query returns `null` for an invalid model ID, a mismatch,
or a connection that does not belong to the organization, does not reach the model, or does not enable classifiers.

An allowed call receives `{ available: true, windows: [] }` or `{ available: false, windows: [] }` if the
stored credential has expired. An empty list means the connector has no subscription data to report.
The query keeps the key sealed and makes no network requests. It checks local access only. TypeSafe's
[account model list](https://docs.typesafe.ai/api/list-models), key revocations, rate limits and outages
can change independently.

### Run a classification

A step calls the classifier through the typed client in `jive-resource-provider-classifier/client/index.ts`.
The connector sends the long-context header TypeSafe requires for longer input, maps TypeSafe's `noul` answers
to the provider's `yesNo` questions, and reports rate limits and outages as `unavailable` without passing on
TypeSafe's reply text.

## Moving from jive-connector-classifier-typesafe

This package was developed as `jive-connector-classifier-typesafe` and never published to npm under that name, so
only a consumer that referenced its git branch needs to change:

- Rename the dependency from `jive-connector-classifier-typesafe` to `jive-connector-typesafe`.
- Import the component from `jive-connector-typesafe/convex.config.js` and the identity from
  `jive-connector-typesafe`.
- Update classifier provider imports and the dependency to `jive-resource-provider-classifier`.
- Call `connection.connect` with `requested: [{ provider: "classifier", resourceType: "classifier" }]` after the user
  selects Classifiers.

Keep the existing Convex mount, including any custom mount name.

Upgrade the package on the same deployment with the same `CONNECTION_KEY`. Rows created before resource selection
inherit only `classifier/classifier`. Legacy rows in the deprecated `grants` table can be drained via
`connection.clearGrants`. The [jive-sh organization installation list](https://github.com/jive-sh/jive-sh-organization/blob/21abd7ac2350908f6e85de471639720f542fba6a/src/convex/installed.ts)
omits this connector. That configuration requires no migration for it.

## Verification

`bun run jive:cicd:audit` follows `bun run jive:cicd:build`, which emits the component and checks its generated contract. The audit type-checks, tests, lints and format-checks the package with [the settings every Jive package shares](https://github.com/jive-sh/jive-abstract-library#the-shared-lint-and-format-settings), which ban `null` and `undefined`: what may be absent is an `Option`. It also mounts the packed component in the example Convex app
in `example/convex`. `bunfig.toml` preloads `test/this-machine-only.ts` so test HTTP traffic can only reach `127.0.0.1`,
and `TYPESAFE_API_URL` (defaulting to `https://api.typesafe.ai/v1`) refuses non-HTTPS addresses outside `127.0.0.1`.
Its real loopback HTTP contract suite (`test/fake-typesafe.ts` + `test/http-contracts.test.ts`) exercises `GET /v1/models`
and `POST /v1/systemone` over `127.0.0.1` (`Bun.serve`): sign-in, disconnect, sealing, grant and reach checks, batched
classification wire serialization, redirect refusal (`302`), TCP unreachable and timeout cancellation, upstream failures,
`401` sign-in expiry transitions, and refusing a reply that echoes the key. Its unit suites (`test/component.test.ts`,
`test/credential.test.ts`) also cover capacity queries, fake-timer 20-second timeouts, and requested resource combinations
for `credentialFor`. No test calls TypeSafe's live API.

The HTTP tests also run `runConnectorConformance` from `jive-abstract-connector` against the real Convex component.
They check resource selection, sealed storage, and rejection of calls from another organization or outside the
connection's model reach before any HTTP request. The loopback server returns a reply containing the test key,
then HTTP 403, 429, 503 and 401 responses. Only 401 expires the sign-in. After reconnecting, one test revokes the
key on the loopback server and checks that disconnect succeeds. A second leaves the key active and checks that
the shared suite reports the disconnect refusal and the account stays connected.
