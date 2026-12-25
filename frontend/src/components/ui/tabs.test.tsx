// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

const FIRST = "Account and identity details";
const SECOND = "Connected products with a complete descriptive label";
const THIRD = "Appearance and accessibility preferences";

function TabsHarness() {
  const [value, setValue] = useState("first");
  return (
    <Tabs value={value} onValueChange={(next) => setValue(next)}>
      <TabsList aria-label="Example sections">
        <TabsTrigger value="first">{FIRST}</TabsTrigger>
        <TabsTrigger value="second">{SECOND}</TabsTrigger>
        <TabsTrigger value="third">{THIRD}</TabsTrigger>
      </TabsList>
      <TabsContent value="first">Identity panel</TabsContent>
      <TabsContent value="second">Connections panel</TabsContent>
      <TabsContent value="third">Appearance panel</TabsContent>
    </Tabs>
  );
}

afterEach(() => cleanup());

describe("shared inner tabs", () => {
  it("keeps complete labels available and moves visible focus with keyboard selection", async () => {
    const user = userEvent.setup();
    render(<TabsHarness />);
    const first = screen.getByRole("tab", { name: FIRST });
    const second = screen.getByRole("tab", { name: SECOND });
    const third = screen.getByRole("tab", { name: THIRD });

    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel")).toHaveProperty("textContent", "Identity panel");
    first.focus();
    await user.keyboard("{ArrowRight}");

    await waitFor(() => expect(document.activeElement).toBe(second));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(second.getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByRole("tabpanel")).toHaveProperty("textContent", "Connections panel");

    await user.click(third);
    expect(third.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(third);
    expect(screen.getByText("Appearance panel")).toHaveProperty("tabIndex", 0);
  });
});
