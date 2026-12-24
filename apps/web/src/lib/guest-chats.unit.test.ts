import { describe, expect, it } from "vitest";
import {
  avatarLetter,
  CHATS_EMPTY_TEXT,
  chatRows,
  DELETED_UNIT_TEXT,
  GUEST_CHAT_SELECT,
  listDate,
  previewText,
  type GuestChatConversation,
  type GuestChatUnit,
} from "@/lib/guest-chats";

const UNIT_A = "00000000-0000-0000-0002-00000000000a";
const UNIT_B = "00000000-0000-0000-0002-00000000000b";

const UNITS = new Map<string, GuestChatUnit>([
  [UNIT_A, { id: UNIT_A, name: "Sea View Apartment", chat_available: true }],
  [UNIT_B, { id: UNIT_B, name: "garden room", chat_available: false }],
]);

function conversation(
  id: string,
  unitId: string | null,
  createdAt: string,
  message: GuestChatConversation["message"] = [],
): GuestChatConversation {
  return { id, property_unit_id: unitId, created_at: createdAt, message };
}

describe("chatRows", () => {
  it("orders by the last message time, not by the conversation's creation", () => {
    const rows = chatRows(
      [
        conversation("c1", UNIT_A, "2026-12-15T10:00:00Z", [
          { role: "guest", content: "Hi", created_at: "2026-12-15T10:01:00Z" },
        ]),
        conversation("c2", UNIT_B, "2026-12-10T10:00:00Z", [
          { role: "assistant", content: "Welcome", created_at: "2026-12-20T15:02:00Z" },
        ]),
      ],
      UNITS,
    );
    expect(rows.map((row) => row.id)).toEqual(["c2", "c1"]);
    expect(rows[0]).toEqual({
      id: "c2",
      unitId: UNIT_B,
      name: "garden room",
      chatAvailable: false,
      lastAt: "2026-12-20T15:02:00Z",
      preview: "Assistant: Welcome",
      letter: "G",
    });
  });

  it("falls back to the conversation's creation for an empty conversation", () => {
    const rows = chatRows(
      [
        conversation("c1", UNIT_A, "2026-12-15T10:00:00Z", [
          { role: "guest", content: "Hi", created_at: "2026-12-14T10:00:00Z" },
        ]),
        conversation("c2", UNIT_A, "2026-12-16T10:00:00Z", null),
      ],
      UNITS,
    );
    expect(rows.map((row) => row.id)).toEqual(["c2", "c1"]);
    expect(rows[0].lastAt).toBe("2026-12-16T10:00:00Z");
    expect(rows[0].preview).toBe("No messages yet.");
  });

  it("orders the same last activity by id", () => {
    const rows = chatRows(
      [
        conversation("c2", UNIT_A, "2026-12-15T10:00:00Z"),
        conversation("c1", UNIT_A, "2026-12-15T10:00:00Z"),
      ],
      UNITS,
    );
    expect(rows.map((row) => row.id)).toEqual(["c1", "c2"]);
  });

  it("names a deleted unit or a unit the lookup did not find", () => {
    const rows = chatRows(
      [
        conversation("c1", null, "2026-12-15T10:00:00Z"),
        conversation("c2", "00000000-0000-0000-0002-0000000000ff", "2026-12-14T10:00:00Z"),
      ],
      UNITS,
    );
    for (const row of rows) {
      expect(row.name).toBe(DELETED_UNIT_TEXT);
      expect(row.unitId).toBeNull();
      expect(row.chatAvailable).toBe(false);
      expect(row.letter).toBe("U");
    }
  });
});

describe("previewText", () => {
  it("prefixes the sender", () => {
    expect(previewText({ role: "guest", content: "Hi", created_at: "" })).toBe("You: Hi");
    expect(previewText({ role: "assistant", content: "Hello", created_at: "" })).toBe(
      "Assistant: Hello",
    );
    expect(previewText({ role: "host", content: "Sure", created_at: "" })).toBe("Host: Sure");
  });

  it("prefixes the sender as a host sees it", () => {
    expect(previewText({ role: "guest", content: "Hi", created_at: "" }, "host")).toBe("Guest: Hi");
    expect(previewText({ role: "host", content: "Sure", created_at: "" }, "host")).toBe(
      "You: Sure",
    );
  });

  it("says when there is no message", () => {
    expect(previewText(null)).toBe("No messages yet.");
  });

  it("turns multi-line content into one line", () => {
    expect(
      previewText({ role: "guest", content: "  Is the\n\npool\topen? ", created_at: "" }),
    ).toBe("You: Is the pool open?");
  });
});

describe("avatarLetter", () => {
  it("takes the first letter of the trimmed name, upper-cased", () => {
    expect(avatarLetter("sea view")).toBe("S");
    expect(avatarLetter("  loft")).toBe("L");
    expect(avatarLetter("")).toBe("?");
    expect(avatarLetter("   ")).toBe("?");
  });
});

describe("listDate", () => {
  it("formats the day and the short month", () => {
    expect(listDate("2026-12-20T15:02:00Z")).toBe("20 Dec");
  });
});

describe("constants", () => {
  it("names the texts and embeds the message in the list query", () => {
    expect(CHATS_EMPTY_TEXT).toBe("No conversations yet");
    expect(DELETED_UNIT_TEXT).toBe("Unit no longer listed");
    expect(GUEST_CHAT_SELECT).toContain("message(role, content, created_at)");
  });
});
