// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import DocsPage from "./DocsPage";

const docs = vi.hoisted(() => ({
  selected: null as string | null,
  topics: [
    { slug: "deployment", title: "deployment", body: "# Deployment\nDEPLOYMENT repo body" },
    { slug: "sse-guide", title: "sse guide", body: "# SSE Guide\nSSE repo body" },
    { slug: "task-queue-ops", title: "task queue ops", body: "# Task Queue Ops\nTASK QUEUE repo body" },
    { slug: "chat-operations", title: "chat operations", body: "# Chat Operations\nCHAT repo body" },
    { slug: "env-vars", title: "env vars", body: "# Environment Variables\nENV VARS repo body" },
    { slug: "api-errors", title: "api errors", body: "# API Errors\nAPI ERRORS repo body" },
  ],
}));

vi.mock("../../api/docs", () => ({
  useDocTopics: () => ({
    data: docs.topics.map(({ slug, title }) => ({ slug, title })),
    isLoading: false,
    isError: false,
    error: null,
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
});
