import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuth } from "../api/auth";
import Login from "./Login";

const initialAuthState = useAuth.getState();

beforeEach(() => {
  useAuth.setState({
    busy: false,
    error: null,
    login: vi.fn().mockResolvedValue(undefined),
  });
});

afterEach(() => {
  useAuth.setState(initialAuthState, true);
});

describe("Login", () => {
  it("starts with empty controlled credentials and submits the entered values", async () => {
    const user = userEvent.setup();
    const login = useAuth.getState().login;
    render(<Login />);

    const username = screen.getByLabelText("Username");
    const password = screen.getByLabelText("Password");
    expect(username).toHaveValue("");
    expect(password).toHaveValue("");
    expect(username).toHaveAttribute("autocomplete", "username");
    expect(password).toHaveAttribute("autocomplete", "current-password");

    await user.type(username, "analyst");
    await user.type(password, "correct horse battery staple");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(login).toHaveBeenCalledWith("analyst", "correct horse battery staple");
  });
});
