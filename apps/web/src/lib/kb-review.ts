// Texts of the knowledge base review (issue #279). When an entry is due is decided in the database
// (private.kb_review_due), never here.

// "14 March 2026": the European day-month-year order, in UTC so server and tests agree.
const CONFIRMED_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

export function lastConfirmedText(confirmedAt: string): string {
  return `Last confirmed ${CONFIRMED_FORMAT.format(new Date(confirmedAt))}`;
}

export function reviewCountText(count: number): string | null {
  if (count === 0) {
    return null;
  }
  return count === 1 ? "1 entry to review" : `${count} entries to review`;
}
