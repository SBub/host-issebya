"use client";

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
    <div>
      <label htmlFor="ical-export-url">Export link for other platforms</label>{" "}
      <input
        id="ical-export-url"
        type="text"
        readOnly
        value={url}
        onFocus={(event) => event.currentTarget.select()}
      />{" "}
      <button type="button" onClick={onCopy}>
        Copy
      </button>
      {copy === "idle" ? null : <span role="status"> {COPY_TEXT[copy]}</span>}
      <p>
        Paste this link into Airbnb, Booking.com or VRBO so they see the nights booked here. Keep it
        private.
      </p>
    </div>
  );
}
