"use client";

import { useActionState } from "react";
import { sendCode, verifyCode, type LoginState } from "@/app/login/actions";

async function loginAction(prev: LoginState, formData: FormData): Promise<LoginState> {
  return formData.get("intent") === "verify"
    ? verifyCode(prev, formData)
    : sendCode(prev, formData);
}

export function LoginForm({ next }: { next: string }) {
  const [state, formAction, pending] = useActionState(loginAction, {
    step: "email",
    email: "",
    next,
  });

  if (state.step === "code") {
    return (
      <form action={formAction}>
        <input type="hidden" name="intent" value="verify" />
        <input type="hidden" name="email" value={state.email} />
        <input type="hidden" name="next" value={state.next} />
        <p>We sent a 6-digit code to {state.email}.</p>
        <label>
          Code{" "}
          <input
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
          />
        </label>{" "}
        <button type="submit" disabled={pending}>
          Log in
        </button>
        {state.error ? <p role="alert">{state.error}</p> : null}
      </form>
    );
  }

  return (
    <form action={formAction}>
      <input type="hidden" name="intent" value="send" />
      <input type="hidden" name="next" value={state.next} />
      <label>
        Email{" "}
        <input name="email" type="email" autoComplete="email" defaultValue={state.email} required />
      </label>{" "}
      <button type="submit" disabled={pending}>
        Send code
      </button>
      {state.error ? <p role="alert">{state.error}</p> : null}
    </form>
  );
}
