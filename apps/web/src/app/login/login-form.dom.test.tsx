import { fireEvent, screen } from "@testing-library/dom";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LoginState } from "@/app/login/actions";

// The restyled login form (issue #244) keeps its field names, labels, hidden inputs, button labels,
// the code-step sentence and the alert role, which the login flow and its tests rely on.

const sendCode = vi.fn(async (prev: LoginState, _formData: FormData): Promise<LoginState> => prev);
const verifyCode = vi.fn(
  async (prev: LoginState, _formData: FormData): Promise<LoginState> => prev,
);

vi.mock("@/app/login/actions", () => ({ sendCode, verifyCode }));

const { LoginForm } = await import("@/app/login/login-form");

afterEach(() => {
  cleanup();
  sendCode.mockReset();
  verifyCode.mockReset();
});

function hiddenValue(form: HTMLFormElement, name: string): string | null {
  const input = form.querySelector<HTMLInputElement>(`input[type="hidden"][name="${name}"]`);
  return input ? input.value : null;
}

async function submit(form: HTMLFormElement) {
  await act(async () => {
    fireEvent.submit(form);
  });
}

describe("LoginForm", () => {
  it("renders the email step", () => {
    render(<LoginForm next="/dashboard" />);
    const email = screen.getByLabelText("Email") as HTMLInputElement;
    expect(email.name).toBe("email");
    expect(email.type).toBe("email");
    expect(email.required).toBe(true);
    const form = email.closest("form") as HTMLFormElement;
    expect(hiddenValue(form, "intent")).toBe("send");
    expect(hiddenValue(form, "next")).toBe("/dashboard");
    expect(screen.getByRole("button", { name: "Send code" })).toBeTruthy();
  });

  it("moves to the code step after sending the code", async () => {
    sendCode.mockResolvedValue({ step: "code", email: "a@b.test", next: "/dashboard" });
    render(<LoginForm next="/dashboard" />);
    await submit(screen.getByLabelText("Email").closest("form") as HTMLFormElement);

    expect(screen.getByText("We sent a 6-digit code to a@b.test.")).toBeTruthy();
    const code = screen.getByLabelText("Code") as HTMLInputElement;
    expect(code.name).toBe("code");
    const form = code.closest("form") as HTMLFormElement;
    expect(hiddenValue(form, "intent")).toBe("verify");
    expect(hiddenValue(form, "email")).toBe("a@b.test");
    expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
  });

  it("shows a returned error as an alert", async () => {
    sendCode.mockResolvedValue({
      step: "email",
      email: "",
      next: "/dashboard",
      error: "Enter your email address.",
    });
    render(<LoginForm next="/dashboard" />);
    await submit(screen.getByLabelText("Email").closest("form") as HTMLFormElement);
    expect(screen.getByRole("alert").textContent).toBe("Enter your email address.");
  });
});
