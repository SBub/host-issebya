"use client";

import { Button, Callout, Flex, Link, Text, TextField } from "@radix-ui/themes";
import NextLink from "next/link";
import { useActionState } from "react";
import { listProperty, type ListPropertyState } from "@/app/host/start/actions";

export function ListPropertyForm() {
  const [state, formAction, pending] = useActionState<ListPropertyState, FormData>(
    listProperty,
    {},
  );

  if (state.error === "already-owner") {
    return (
      <Text as="p">
        You already have a host profile.{" "}
        <Link asChild>
          <NextLink href="/dashboard">Go to your dashboard</NextLink>
        </Link>
      </Text>
    );
  }

  return (
    <form action={formAction}>
      <Flex direction="column" gap="3">
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            Business name
            <TextField.Root name="name" required maxLength={200} size="3" />
          </Flex>
        </Text>
        <Button type="submit" size="3" disabled={pending}>
          List your property
        </Button>
        {state.error ? (
          <Callout.Root color="red" role="alert">
            <Callout.Text>{state.error}</Callout.Text>
          </Callout.Root>
        ) : null}
      </Flex>
    </form>
  );
}
