"use client";

import { Box, Button, Text } from "@radix-ui/themes";
import { useState } from "react";
import { needsClamp, textParagraphs } from "@/lib/stay-listing";

// A host's text with its line breaks as paragraphs, clamped to about four lines with Show more /
// Show less when it is long. The full text is always in the DOM; only its height is limited.
export function ClampedText({ text, id }: { text: string; id?: string }) {
  const [expanded, setExpanded] = useState(false);
  const clamp = needsClamp(text);
  const paragraphs = textParagraphs(text);
  return (
    <>
      <Box
        id={id}
        style={
          clamp && !expanded
            ? { maxHeight: "calc(4 * var(--line-height-3))", overflow: "hidden" }
            : undefined
        }
      >
        {paragraphs.map((paragraph, index) => (
          <Text
            as="p"
            size="3"
            key={`${index}-${paragraph}`}
            mb={index < paragraphs.length - 1 ? "2" : undefined}
          >
            {paragraph}
          </Text>
        ))}
      </Box>
      {clamp ? (
        <Button
          type="button"
          variant="ghost"
          mt="2"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show less" : "Show more"}
        </Button>
      ) : null}
    </>
  );
}
