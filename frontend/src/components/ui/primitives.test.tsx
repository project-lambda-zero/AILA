import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Alert, AlertDescription } from "./alert";
import { Badge, badgeVariants } from "./badge";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { Tabs, TabsList, TabsTrigger } from "./tabs";
import { toggleVariants } from "./toggle";

describe("shared UI primitive contracts", () => {
  it("keeps inactive tab labels at full foreground", () => {
    render(
      <Tabs value="active">
        <TabsList aria-label="Example sections">
          <TabsTrigger value="active">Active</TabsTrigger>
          <TabsTrigger value="inactive">Inactive</TabsTrigger>
        </TabsList>
      </Tabs>,
    );

    const inactive = screen.getByRole("tab", { name: "Inactive" });
    expect(inactive).toHaveClass("text-foreground");
    expect(inactive.className).not.toContain("text-foreground/60");
    expect(inactive.className).not.toContain("dark:text-muted-foreground");
  });

  it("supports programmatic title focus and dynamic dialog viewport limits", () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Account view</DialogTitle>
        </DialogContent>
      </Dialog>,
    );

    const title = screen.getByText("Account view");
    expect(title).toHaveAttribute("tabindex", "-1");
    expect(title.closest('[data-slot="dialog-content"]')).toHaveClass(
      "max-h-[calc(100dvh-2rem)]",
      "overflow-y-auto",
    );
  });

  it("uses full destructive foreground for alert text and nested actions", () => {
    const { container } = render(
      <Alert variant="destructive">
        <AlertDescription>History unavailable</AlertDescription>
      </Alert>,
    );

    const alert = container.querySelector('[data-slot="alert"]');
    expect(alert).toHaveClass("text-destructive");
    expect(alert?.className).toContain("*:data-[slot=alert-description]:text-destructive");
    expect(alert?.className).not.toContain("text-destructive/90");
  });

  it("transitions only intentional toggle colors and shadows", () => {
    const classes = toggleVariants();

    expect(classes).toContain("transition-[color,background-color,border-color,box-shadow]");
    expect(classes).not.toContain("transition-all");
  });

  it("offers an opt-in wrapping badge without changing default badge geometry", () => {
    const defaultClasses = badgeVariants();
    const { container } = render(<Badge data-wrap="true">Long branch status</Badge>);
    const badge = container.firstElementChild;

    expect(defaultClasses).toContain("h-5");
    expect(defaultClasses).toContain("whitespace-nowrap");
    expect(badge).toHaveAttribute("data-wrap", "true");
    expect(badge).toHaveClass(
      "data-[wrap=true]:h-auto",
      "data-[wrap=true]:max-w-full",
      "data-[wrap=true]:whitespace-normal",
      "data-[wrap=true]:[overflow-wrap:anywhere]",
    );
  });
});
