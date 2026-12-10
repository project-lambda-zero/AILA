// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import OperationExactValue from "./OperationExactValue";

afterEach(cleanup);

describe("OperationExactValue", () => {
  it("does not hide machine keys or reinterpret exact argument strings", () => {
    render(<OperationExactValue value={{
      fingerprint: "fp-user-value",
      idempotency_key: "user-key",
      json_string: "{\"not\":\"parsed\"}",
      empty: "",
      nullable: null,
      array: [0, false],
    }} />);

    expect(screen.getByText("fingerprint")).toBeTruthy();
    expect(screen.getByText("fp-user-value")).toBeTruthy();
    expect(screen.getByText("idempotency_key")).toBeTruthy();
    expect(screen.getByText("user-key")).toBeTruthy();
    expect(screen.getByText('{"not":"parsed"}')).toBeTruthy();
    expect(screen.getByText('""')).toBeTruthy();
    expect(screen.getByText("null")).toBeTruthy();
    expect(screen.getByText("0")).toBeTruthy();
    expect(screen.getByText("false")).toBeTruthy();
  });
});
