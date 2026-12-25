// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DocsPage from "./DocsPage";

const docs = vi.hoisted(() => ({
  selected: null as string | null,
  topicsError: null as Error | null,
  refetch: vi.fn(),
  topics: [
    { slug: "deployment", title: "deployment", body: "# Deployment\nDEPLOYMENT repo body" },
    { slug: "sse-guide", title: "sse guide", body: "# SSE Guide\nSSE repo body" },
    { slug: "task-queue-ops", title: "task queue ops", body: "# Task Queue Ops\nTASK QUEUE repo body" },
    { slug: "chat-operations", title: "chat operations", body: "# Chat Operations\nCHAT repo body" },
    {
      slug: "icuhub-onboarding",
      title: "ICUHUB self-service onboarding",
      body: "# ICUHUB self-service onboarding\nICUHUB repo body\n\n[Environment variables](ENV_VARS.md)\n\n[External reference](https://example.test/ENV_VARS.md)\n\n| Setting | Value |\n|---|---|\n| Test action | Test integration |",
    },
    { slug: "env-vars", title: "env vars", body: "# Environment Variables\nENV VARS repo body" },
    { slug: "api-errors", title: "api errors", body: "# API Errors\nAPI ERRORS repo body" },
  ],
}));

vi.mock("../../api/docs", () => ({
  useDocTopics: () => ({
    data: docs.topicsError ? undefined : docs.topics.map(({ slug, title }) => ({ slug, title })),
    isLoading: false,
    isError: docs.topicsError !== null,
    error: docs.topicsError,
    refetch: docs.refetch,
  }),
  useDocTopic: (slug: string | null) => {
    docs.selected = slug;
    const topic = docs.topics.find((candidate) => candidate.slug === slug);
    return {
      data: topic ? { slug: topic.slug, title: topic.title, body: topic.body } : undefined,
      isLoading: false,
      isError: false,
      error: null,
    };
  },
}));

afterEach(() => {
  cleanup();
  docs.selected = null;
  docs.topicsError = null;
  docs.refetch.mockReset();
});

function renderPage() {
  return render(<DocsPage windowId="platform-docs" title="Docs" onBack={vi.fn()} onMinimize={vi.fn()} />);
}

describe("DocsPage operational topic navigation", () => {
  it("resolves every operational topic and renders the body for its registered slug", async () => {
    renderPage();

    expect(await screen.findByText("DEPLOYMENT repo body")).toBeTruthy();
    for (const topic of docs.topics) {
      expect(screen.getByRole("button", { name: topic.title })).toBeTruthy();
    }

    for (const topic of docs.topics) {
      fireEvent.click(screen.getByRole("button", { name: topic.title }));
      expect(docs.selected).toBe(topic.slug);
      const marker = topic.body.split("\n")[1];
      expect(await screen.findByText(marker)).toBeTruthy();
      expect(screen.getByRole("button", { name: topic.title }).getAttribute("aria-pressed")).toBe("true");
    }
  });

  it("names a malformed topic-list failure and offers Retry", async () => {
    docs.topicsError = new Error("GET /docs/topics returned a malformed topic list");
    renderPage();

    expect(await screen.findByText("Documentation could not be loaded")).toBeTruthy();
    expect(screen.getByText("GET /docs/topics returned a malformed topic list")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(docs.refetch).toHaveBeenCalledOnce();
  });

  it("renders the ICUHUB guide with working tables and catalog links", async () => {
    renderPage();
    fireEvent.click(screen.getByRole("button", { name: "ICUHUB self-service onboarding" }));

    expect(await screen.findByRole("table")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Setting" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "Test integration" })).toBeTruthy();
    const external = screen.getByRole("link", { name: "External reference" });
    expect(external.getAttribute("target")).toBe("_blank");
    expect(external.getAttribute("rel")).toBe("noreferrer");
    fireEvent.click(screen.getByRole("link", { name: "Environment variables" }));

    expect(docs.selected).toBe("env-vars");
    expect(await screen.findByText("ENV VARS repo body")).toBeTruthy();
  });
});
