import { createHash } from "node:crypto";

// A feed URL often carries a private token of the other platform. Logs name a feed by its host
// and a short hash of the whole URL, never the URL itself.
export function describeFeedUrl(url: string): string {
  const hash = createHash("sha256").update(url).digest("hex").slice(0, 8);
  let host: string;
  try {
    host = new URL(url).hostname || "invalid-url";
  } catch {
    host = "invalid-url";
  }
  return `${host} #${hash}`;
}
