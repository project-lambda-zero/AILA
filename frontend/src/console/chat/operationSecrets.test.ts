import { describe, expect, it } from "vitest";

import type { JsonSchema } from "../../api/operations";
import {
  collectOperationSecrets,
  operationSecretPlaceholders,
  operationSecretsMatchPlaceholders,
  restoreOperationSecrets,
} from "./operationSecrets";

const schema: JsonSchema = {
  $defs: { secret: { type: "string", writeOnly: true } },
  type: "object",
  properties: {
    body: {
      type: "object",
      properties: {
        credential_imports: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              value: { anyOf: [{ $ref: "#/$defs/secret" }, { type: "null" }] },
            },
          },
        },
      },
    },
    metadata: {
      type: "object",
      additionalProperties: { $ref: "#/$defs/secret" },
    },
  },
};

function placeholder(salt: string) {
  return {
    __aila_secure_input__: {
      salt: salt.repeat(64),
      sha256: "b".repeat(64),
    },
  };
}

describe("operationSecrets", () => {
  it("collects only declared secret strings at escaped argument JSON pointers", () => {
    expect(collectOperationSecrets(schema, {
      body: {
        credential_imports: [
          { name: "first", value: "cookie-one" },
          { name: "nullable", value: null },
          { name: "missing" },
        ],
      },
      metadata: { "a/b~c": "mapped-secret" },
      undeclared: "not-collected",
    })).toEqual({
      "/body/credential_imports/0/value": "cookie-one",
      "/metadata/a~1b~0c": "mapped-secret",
    });
  });

  it("discovers placeholders, requires exact pointer sets, and restores revision values", () => {
    const actionArguments = {
      body: {
        credential_imports: [
          { name: "first", value: placeholder("a") },
          { name: "second", value: placeholder("c") },
        ],
      },
    };
    const pointers = [
      "/body/credential_imports/0/value",
      "/body/credential_imports/1/value",
    ];
    expect(operationSecretPlaceholders(actionArguments).map(({ path }) => path)).toEqual(pointers);
    expect(operationSecretsMatchPlaceholders(actionArguments, { [pointers[0]]: "one" })).toBe(false);
    expect(operationSecretsMatchPlaceholders(actionArguments, {
      [pointers[0]]: "one",
      [pointers[1]]: "two",
      "/stale": "stale",
    })).toBe(false);
    expect(operationSecretsMatchPlaceholders(actionArguments, {
      [pointers[0]]: "one",
      [pointers[1]]: "two",
    })).toBe(true);

    expect(restoreOperationSecrets(actionArguments, { [pointers[0]]: "remembered" })).toEqual({
      body: {
        credential_imports: [
          { name: "first", value: "remembered" },
          { name: "second", value: "" },
        ],
      },
    });
    expect(actionArguments.body.credential_imports[0].value).toEqual(placeholder("a"));
  });
});
