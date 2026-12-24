"use client";

import { Button, Callout, Flex, Text, TextField } from "@radix-ui/themes";
import { useActionState } from "react";
import { sendCode, verifyCode, type LoginState } from "@/app/login/actions";

async function loginAction(prev: LoginState, formData: FormData): Promise<LoginState> {
  return formData.get("intent") === "verify"
    ? verifyCode(prev, formData)
    : sendCode(prev, formData);
}

function LoginError({ error }: { error?: string }) {
  return error ? (
    <Callout.Root color="red" role="alert">
      <Callout.Text>{error}</Callout.Text>
    </Callout.Root>
  ) : null;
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
        <Flex direction="column" gap="3">
          <Text as="p" size="2">
            We sent a 6-digit code to {state.email}.
          </Text>
          <Text as="label" size="2" weight="medium">
            <Flex direction="column" gap="1">
              Code
              <TextField.Root
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                size="3"
              />
            </Flex>
          </Text>
          <Button type="submit" size="3" disabled={pending}>
            Log in
          </Button>
          <LoginError error={state.error} />
        </Flex>
      </form>
    );
  }

  return (
    <form action={formAction}>
      <input type="hidden" name="intent" value="send" />
      <input type="hidden" name="next" value={state.next} />
      <Flex direction="column" gap="3">
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            Email
            <TextField.Root
              name="email"
              type="email"
              autoComplete="email"
              defaultValue={state.email}
              required
              size="3"
            />
          </Flex>
        </Text>
        <Button type="submit" size="3" disabled={pending}>
          Send code
        </Button>
        <LoginError error={state.error} />
      </Flex>
    </form>
  );
}
