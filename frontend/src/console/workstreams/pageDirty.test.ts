// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { pagePaneHasDirtyFields } from "./pageDirty";

function renderPane(id = "page-1"): HTMLElement {
  document.body.innerHTML = `<section data-pane-id="${id}"><form><input name="title" value="original"><textarea>original</textarea><select><option selected>one</option><option>two</option></select></form></section>`;
  return document.querySelector("section")!;
}

describe("pagePaneHasDirtyFields", () => {
  it("accepts pristine forms and ignores fields in other panes", () => {
    renderPane();
    const other = document.createElement("section");
    other.setAttribute("data-pane-id", "other");
    other.innerHTML = '<input value="changed">';
    document.body.append(other);
    expect(pagePaneHasDirtyFields("page-1")).toBe(false);
  });

  it("detects edited text, textareas, and selections", () => {
    renderPane();
    const input = document.querySelector("input")!;
    input.value = "changed";
    expect(pagePaneHasDirtyFields("page-1")).toBe(true);

    input.value = input.defaultValue;
    const textarea = document.querySelector("textarea")!;
    textarea.value = "changed";
    expect(pagePaneHasDirtyFields("page-1")).toBe(true);

    textarea.value = textarea.defaultValue;
    const select = document.querySelector("select")!;
    select.value = "two";
    expect(pagePaneHasDirtyFields("page-1")).toBe(true);
  });

  it("honors an explicit dirty marker for custom editors", () => {
    document.body.innerHTML = '<section data-pane-id="page-1"><div data-workstream-dirty="true"></div></section>';
    expect(pagePaneHasDirtyFields("page-1")).toBe(true);
  });
});
