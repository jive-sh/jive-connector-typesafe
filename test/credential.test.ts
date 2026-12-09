import { expect, test } from "bun:test";
import { classifier } from "jive-abstract-resource-provider-classifier";
import { classifierResource, credentialFor } from "../src/component/credential";

test("the sole classifier resource asks for an unscoped TypeSafe API key", () => {
  expect(classifier.kind).toBe(classifierResource.provider);
  expect(Object.keys(classifier.resourceTypes)).toEqual([classifierResource.resourceType]);
  expect(classifier.resourceTypes.classifier.permissions).toEqual(["read", "classify"]);
  const { request, warning } = credentialFor({ requested: [classifierResource] });
  expect(request).toEqual({ scopes: [], parameters: { credential: "apiKey" } });
  expect(warning).toBe(
    "TypeSafe API keys have no scopes, so this key can list every model on your TypeSafe account and run "
      + "classifications billed to it. It works until you delete it on the API Keys page of the TypeSafe console.",
  );
});

test("the plan for a repeated type still asks for one key", () => {
  expect(credentialFor({ requested: [classifierResource, classifierResource] }))
    .toEqual(credentialFor({ requested: [classifierResource] }));
});
