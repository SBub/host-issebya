"use client";

import { Avatar, DropdownMenu, Flex, IconButton, Text } from "@radix-ui/themes";
import NextLink from "next/link";
import { useRef } from "react";
import { avatarLetter } from "@/lib/guest-chats";
import { privacyPath } from "@/lib/routes";

// The avatar at the top right: a round letter that opens the profile menu (who is signed in, the
// host's account pages while hosting, the switch between hosting and travelling, the analytics
// choice while analytics is on, Log out). Log out stays a form posting to the signOut server action.
export function ProfileMenu({
  email,
  menuLinks = [],
  switchItem,
  analyticsChoice,
  signOut,
}: {
  email: string;
  menuLinks?: { label: string; href: string }[];
  switchItem: { label: string; href: string };
  analyticsChoice: boolean;
  signOut: () => Promise<void>;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const letter = avatarLetter(email);
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          <IconButton variant="ghost" radius="full" aria-label="Profile menu">
            <Avatar radius="full" size="2" fallback={letter} />
          </IconButton>
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" sideOffset={6} style={{ minWidth: 220 }}>
          <Flex direction="column" px="3" py="2">
            <Text size="1" color="gray">
              Signed in as
            </Text>
            <Text size="2" weight="medium">
              {email}
            </Text>
          </Flex>
          <DropdownMenu.Separator />
          {menuLinks.map((link) => (
            <DropdownMenu.Item asChild key={link.href}>
              <NextLink href={link.href}>{link.label}</NextLink>
            </DropdownMenu.Item>
          ))}
          {menuLinks.length > 0 ? <DropdownMenu.Separator /> : null}
          <DropdownMenu.Item asChild>
            <NextLink href={switchItem.href}>{switchItem.label}</NextLink>
          </DropdownMenu.Item>
          {analyticsChoice ? (
            <DropdownMenu.Item asChild>
              <NextLink href={privacyPath}>Analytics choice</NextLink>
            </DropdownMenu.Item>
          ) : null}
          <DropdownMenu.Separator />
          <DropdownMenu.Item onSelect={() => formRef.current?.requestSubmit()}>
            Log out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Root>
      <form ref={formRef} action={signOut} hidden />
    </>
  );
}
