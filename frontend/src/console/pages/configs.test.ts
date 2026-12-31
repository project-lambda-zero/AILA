import { describe, expect, it } from "vitest";

import { PAGE_CONFIGS } from "./configs";

describe("administrator scope terminology", () => {
  it("labels the API-key team selector with accurate platform scope", () => {
    const createAction = PAGE_CONFIGS["admin:api-keys"].pageActions?.find((action) => (
      action.endpoint === "/auth/keys" && action.fields?.some((field) => field.name === "team_id")
    ));

    const teamField = createAction?.fields?.find((field) => field.name === "team_id");

    expect(teamField?.label).toBe("team id (platform administrators only)");
    expect(teamField?.godTierOnly).toBe(true);
  });
});
