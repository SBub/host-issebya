// Client-safe (no server imports): the live inbox keeps a question's card a teammate closed while this
// host still holds a draft in it (issue #66), and says why it closed.

export const ANSWERED_BY_TEAMMATE_TEXT = "Answered by a teammate";
export const DISMISSED_TEXT = "Dismissed";
export const CLOSED_BY_TEAMMATE_TEXT = "Closed by a teammate";

// The note on a kept card, from the status the Realtime payload carried; unknown when the refresh
// came from a rejoin.
export function closedQuestionNote(status: string | null | undefined): string {
  if (status === "answered") return ANSWERED_BY_TEAMMATE_TEXT;
  if (status === "dismissed") return DISMISSED_TEXT;
  return CLOSED_BY_TEAMMATE_TEXT;
}

export type InboxCard<T> = { question: T; closed: boolean };

// The cards after a refresh: every fresh question in server order, open (fresh data wins), plus
// every shown card that left the server list while keep(id) holds, closed, at its previous index
// (clamped to the list). Any other card that left is dropped.
export function mergeInboxCards<T extends { id: string }>(
  shown: ReadonlyArray<InboxCard<T>>,
  fresh: readonly T[],
  keep: (id: string) => boolean,
): InboxCard<T>[] {
  const freshIds = new Set(fresh.map((question) => question.id));
  const result: InboxCard<T>[] = fresh.map((question) => ({ question, closed: false }));
  shown.forEach((card, index) => {
    if (freshIds.has(card.question.id) || !keep(card.question.id)) return;
    result.splice(Math.min(index, result.length), 0, { question: card.question, closed: true });
  });
  return result;
}
