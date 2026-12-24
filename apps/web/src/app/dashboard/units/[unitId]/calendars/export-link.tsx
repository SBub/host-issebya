"use client";

import { Box, Button, Flex, Text, TextField } from "@radix-ui/themes";
import { useState } from "react";

type CopyState = "idle" | "copied" | "failed";

const COPY_TEXT: Record<CopyState, string> = {
  idle: "",
  copied: "Copied",
  failed: "Copy failed, select the link and copy it",
};

// The unit's private iCal export link (issue #160): read-only, with a Copy button.
export function ExportLink({ url }: { url: string }) {
  const [copy, setCopy] = useState<CopyState>("idle");

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  return (
    <Flex direction="column" gap="2">
      <Text as="label" htmlFor="ical-export-url" size="2" weight="medium">
        Export link for other platforms
      </Text>
      <Flex gap="2" align="center" wrap="wrap">
        <Box flexGrow="1" minWidth="220px">
          <TextField.Root
            id="ical-export-url"
            type="text"
            readOnly
            value={url}
            onFocus={(event) => event.currentTarget.select()}
          />
        </Box>
        <Button type="button" variant="soft" onClick={onCopy}>
          Copy
        </Button>
      </Flex>
      {copy === "idle" ? null : (
        <Text role="status" size="2" color={copy === "failed" ? "red" : "green"}>
          {" "}
          {COPY_TEXT[copy]}
        </Text>
      )}
      <Text as="p" size="2" color="gray">
        Paste this link into Airbnb, Booking.com or VRBO so they see the nights booked here. Keep it
        private.
      </Text>
    </Flex>
  );
}
