// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";

import { inertOutside } from "./useDialogFocus";

afterEach(() => {
  document.body.replaceChildren();
});

describe("inertOutside overlapping lifecycles", () => {
  it("restores the original state only after the last owner releases it", () => {
    const outside = document.createElement("button");
    const firstDialog = document.createElement("div");
    const secondDialog = document.createElement("div");
    document.body.append(outside, firstDialog, secondDialog);

    const releaseFirst = inertOutside(firstDialog);
    const releaseSecond = inertOutside(secondDialog);
    expect(outside.inert).toBe(true);

    // Out-of-order Activity/transition cleanup must not leave the older
    // owner's captured `true` behind after both dialogs have disappeared.
    releaseFirst();
    expect(outside.inert).toBe(true);
    releaseSecond();
    expect(outside.inert).toBe(false);

    releaseSecond();
    expect(outside.inert).toBe(false);
  });

  it("preserves a background element that was already inert", () => {
    const outside = document.createElement("button");
    outside.inert = true;
    const firstDialog = document.createElement("div");
    const secondDialog = document.createElement("div");
    document.body.append(outside, firstDialog, secondDialog);

    const releaseFirst = inertOutside(firstDialog);
    const releaseSecond = inertOutside(secondDialog);
    releaseSecond();
    releaseFirst();

    expect(outside.inert).toBe(true);
  });
});
