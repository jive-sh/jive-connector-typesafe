# TypeSafe classification connector

A Convex component that serves the Jive `classifier` provider using TypeSafe System One. Each organization connection holds its own sealed TypeSafe API key. A workflow calls `classifiers.classify` with the bound model id and its `classify` permission. The connector uses the long-context System One header. The credential stays in the component.

## Live use

Mount `jive-connector-classifier-typesafe/convex.config.js` and pass the server's `CONNECTION_KEY` in the component environment. Install the connector in the organization using its exported `typeSafeIdentity` and provision a connection with the organization's existing TypeSafe key through an approved import flow. The component's `connection.connect` action verifies a supplied key using TypeSafe model discovery before sealing it. A workflow binding grants `classify` on the desired model, for example `jev-latest`. The typed client ships in `jive-abstract-connector-classifier/client/index.ts`.

TypeSafe documents bearer keys. The organization needs an approved way to move its existing key into the connector. Revocation happens in the TypeSafe console. When model discovery returns 401 for the revoked key, the component can forget the connection and its grants.

## Verification

`bun test test` exercises the real Convex connector gate with a fake System One endpoint. It covers sealing, grant and reach checks, batched responses, temporary upstream failures, and refusal of a reply that echoes the credential. The pipeline also checks the generated component contract and mounts the built package in the example Convex app.
