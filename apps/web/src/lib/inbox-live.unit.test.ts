import { describe, expect, it } from "vitest";
import {
  ANSWERED_BY_TEAMMATE_TEXT,
  CLOSED_BY_TEAMMATE_TEXT,
  closedQuestionNote,
  DISMISSED_TEXT,
  mergeInboxCards,
} from "@/lib/inbox-live";

const q = (id: string, text = id) => ({ id, text });
const open = (id: string, text = id) => ({ question: q(id, text), closed: false });
const closed = (id: string, text = id) => ({ question: q(id, text), closed: true });

describe("closedQuestionNote", () => {
  it("names the status of a closed question", () => {
    expect(closedQuestionNote("answered")).toBe(ANSWERED_BY_TEAMMATE_TEXT);
    expect(closedQuestionNote("dismissed")).toBe(DISMISSED_TEXT);
  });

  it("falls back when the status is unknown", () => {
    expect(closedQuestionNote(null)).toBe(CLOSED_BY_TEAMMATE_TEXT);
    expect(closedQuestionNote(undefined)).toBe(CLOSED_BY_TEAMMATE_TEXT);
    expect(closedQuestionNote("open")).toBe(CLOSED_BY_TEAMMATE_TEXT);
  });
});

describe("mergeInboxCards", () => {
  it("keeps a card that left the list with a draft, closed, at its old position", () => {
    const shown = [open("a"), open("b"), open("c")];
    const merged = mergeInboxCards(shown, [q("a"), q("c")], (id) => id === "b");
    expect(merged).toEqual([open("a"), closed("b"), open("c")]);
  });

  it("drops a card that left the list without a draft or was closed here", () => {
    const shown = [open("a"), open("b"), open("c")];
    expect(mergeInboxCards(shown, [q("a"), q("c")], () => false)).toEqual([open("a"), open("c")]);
  });

  it("adds a new question in server order", () => {
    const shown = [open("a")];
    expect(mergeInboxCards(shown, [q("n"), q("a")], () => true)).toEqual([open("n"), open("a")]);
  });

  it("clamps a kept card's position to the list", () => {
    const shown = [open("a"), open("b"), open("c")];
    expect(mergeInboxCards(shown, [], (id) => id === "c")).toEqual([closed("c")]);
  });

  it("keeps a closed card on the next refresh while keep holds and drops it after", () => {
    const shown = [open("a"), closed("b")];
    const fresh = [q("a")];
    expect(mergeInboxCards(shown, fresh, () => true)).toEqual([open("a"), closed("b")]);
    expect(mergeInboxCards(shown, fresh, () => false)).toEqual([open("a")]);
  });

  it("reopens a kept card that comes back, with the fresh data", () => {
    const shown = [closed("b", "old")];
    expect(mergeInboxCards(shown, [q("b", "new")], () => true)).toEqual([open("b", "new")]);
  });
});
