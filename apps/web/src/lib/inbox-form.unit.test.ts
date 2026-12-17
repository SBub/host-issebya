import { describe, expect, it } from "vitest";
import { faqTitlePrefill, parseAnswerForm } from "@/lib/inbox-form";

const CLIENT_ID = "00000000-0000-0000-0009-00000000000a";
const UNIT_ID = "00000000-0000-0000-0002-00000000000a";

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    data.set(key, value);
  }
  return data;
}

const SAVED = {
  answer: "  Yes, in the closet.  ",
  client_message_id: CLIENT_ID,
  save_to_kb: "on",
  faq_title: " Is there a crib? ",
  faq_body: "Yes, in the closet.",
  faq_scope: "property",
};

describe("parseAnswerForm", () => {
  it("accepts an answer saved to the whole property", () => {
    expect(parseAnswerForm(form(SAVED))).toMatchObject({
      ok: true,
      value: {
        answer: "Yes, in the closet.",
        clientMessageId: CLIENT_ID,
        saveToKb: true,
        faq: {
          title: "Is there a crib?",
          body: "Yes, in the closet.",
          unitId: null,
          secret: false,
        },
      },
    });
  });

  it("maps a unit scope to its id", () => {
    const parsed = parseAnswerForm(form({ ...SAVED, faq_scope: UNIT_ID }));
    expect(parsed.ok && parsed.value.faq?.unitId).toBe(UNIT_ID);
    expect(parseAnswerForm(form({ ...SAVED, faq_scope: "somewhere" })).ok).toBe(false);
  });

  it("reads the secret box: on is true, absent is false", () => {
    const ticked = parseAnswerForm(form({ ...SAVED, faq_scope: UNIT_ID, faq_secret: "on" }));
    expect(ticked.ok && ticked.value.faq?.secret).toBe(true);
    const unticked = parseAnswerForm(form({ ...SAVED, faq_scope: UNIT_ID }));
    expect(unticked.ok && unticked.value.faq?.secret).toBe(false);
  });

  it("accepts an answer without saving and ignores the FAQ fields", () => {
    const parsed = parseAnswerForm(
      form({ answer: "No.", client_message_id: CLIENT_ID, faq_title: "" }),
    );
    expect(parsed).toMatchObject({ ok: true, value: { saveToKb: false, faq: null } });
  });

  it("refuses a blank answer, a bad client id and a too long FAQ title", () => {
    expect(parseAnswerForm(form({ ...SAVED, answer: "   " }))).toMatchObject({
      ok: false,
      error: expect.stringContaining("answer"),
    });
    expect(parseAnswerForm(form({ ...SAVED, client_message_id: "nope" })).ok).toBe(false);
    expect(parseAnswerForm(form({ ...SAVED, faq_title: "t".repeat(201) }))).toMatchObject({
      ok: false,
      error: expect.stringContaining("FAQ question"),
    });
    expect(parseAnswerForm(form({ ...SAVED, faq_body: "" })).ok).toBe(false);
  });

  it("keeps the submitted values on an error", () => {
    const parsed = parseAnswerForm(form({ ...SAVED, answer: "" }));
    expect(parsed.values.faq_title).toBe(" Is there a crib? ");
  });
});

describe("faqTitlePrefill", () => {
  it("trims the question and cuts it to 200 characters", () => {
    expect(faqTitlePrefill("  Is there a crib?  ")).toBe("Is there a crib?");
    expect(faqTitlePrefill("q".repeat(250))).toHaveLength(200);
  });
});
