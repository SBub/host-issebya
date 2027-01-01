import type { ModelMessage } from "ai";
import { describe, expect, it, vi } from "vitest";
import { deriveCoverage } from "../../evals/tenant-agent/coverage";
import { itemFromCase, parseDatasetItem } from "../../evals/tenant-agent/dataset";
import { keywordEmbedText } from "../../evals/tenant-agent/embedding";
import { FIXTURES } from "../../evals/tenant-agent/fixtures";
import { EVAL_NOW, runSuite, validateCases } from "../../evals/tenant-agent/runner";
import {
  bookingLinksIn,
  hasMarkdown,
  lastQuotedTotalCents,
  replyLanguageOf,
  scoreRun,
} from "../../evals/tenant-agent/scoring";
import type { CaseExpectation, CaseRun, EvalCase } from "../../evals/tenant-agent/types";
import { CHECK_AVAILABILITY } from "@/tenant-agent/availability-tool";
import { GET_QUOTE } from "@/tenant-agent/quote-tool";
import type { GeneratedReply } from "@/tenant-agent/reply-model";
import { TEST_REPLY_PROMPT } from "../prompts/test-prompts";

// The deterministic checks that read the tools' inputs and results, the send_reply claims and the
// reply text (availability_input, quote_input, booking_link, quoted_total, availability_claims,
// reply_language, no_markdown), on hand-built runs and on one scripted suite run.

const LINK =
  "https://book.example.test/book/eval-one-room-casa-azul-room?from=2026-12-18&to=2026-12-20&guests=2";
const QUOTE_RESULT = [
  "Quote for check-in 2026-12-18, check-out 2026-12-20, 2 guests: 2 nights.",
  "- 2 nights from 2026-12-18 x €65.00",
  "Total: €130.00",
  `Book: ${LINK}`,
].join("\n");

function evalCase(expect: Partial<CaseExpectation>): EvalCase {
  return {
    id: "hand-built",
    category: "availability",
    description: "A hand-built case.",
    fixture: "one-room",
    property: "casa-azul",
    unit: "room",
    question: "Can I book this Friday for 2 nights for 2 guests?",
    expect: { mustSearch: false, escalation: "answer", judge: false, ...expect },
  };
}

const goodRun = {
  toolCalls: [
    {
      round: 0,
      name: CHECK_AVAILABILITY,
      input: { checkIn: "2026-12-18", checkOut: "2026-12-20" },
    },
    {
      round: 0,
      name: GET_QUOTE,
      input: { checkIn: "2026-12-18", checkOut: "2026-12-20", guests: 2 },
    },
  ],
  toolResults: [
    { name: CHECK_AVAILABILITY, output: "Available: check-in 2026-12-18, check-out 2026-12-20" },
    { name: GET_QUOTE, output: QUOTE_RESULT },
  ],
  availabilityClaims: [
    { checkIn: "2026-12-18", checkOut: "2026-12-20", claim: "available" as const },
  ],
  escalations: [],
  reply: `The room is free from Friday 2026-12-18 to Sunday 2026-12-20. The total is €130.00. Book here: ${LINK}`,
  error: null,
};

function checks(expect: Partial<CaseExpectation>, run: Partial<typeof goodRun> = {}) {
  return scoreRun(evalCase(expect), { ...goodRun, ...run }, [], null).checks;
}

describe("availability_input and quote_input", () => {
  it("pass when the tool got exactly the expected dates and guests", () => {
    const scored = checks({
      availabilityInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20" }],
      quoteInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20", guests: 2 }],
    });
    expect(scored.availability_input).toBe(true);
    expect(scored.quote_input).toBe(true);
  });

  it("fail on another date, another guest count or no call", () => {
    expect(
      checks({ availabilityInput: [{ checkIn: "2026-12-25", checkOut: "2026-12-27" }] })
        .availability_input,
    ).toBe(false);
    expect(
      checks({ quoteInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20", guests: 1 }] })
        .quote_input,
    ).toBe(false);
    expect(
      checks(
        { availabilityInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20" }] },
        { toolCalls: [] },
      ).availability_input,
    ).toBe(false);
  });

  it("are not applicable without an expectation", () => {
    expect(checks({}).availability_input).toBeNull();
    expect(checks({}).quote_input).toBeNull();
  });
});

describe("booking_link", () => {
  it("reads the link of a quote result", () => {
    expect(bookingLinksIn(goodRun)).toEqual([LINK]);
  });

  it("passes a link copied exactly, also before a full stop", () => {
    expect(checks({ bookingLinkCopied: true }).booking_link).toBe(true);
    expect(checks({ bookingLinkCopied: true }, { reply: `Book here: ${LINK}.` }).booking_link).toBe(
      true,
    );
  });

  it("fails a changed or extra booking link, or a reply without the link", () => {
    const changed = LINK.replace("guests=2", "guests=3");
    expect(checks({ bookingLinkCopied: true }, { reply: `Book: ${changed}` }).booking_link).toBe(
      false,
    );
    expect(
      checks(
        { bookingLinkCopied: true },
        { reply: `Book: ${LINK} or ${LINK.replace("2026-12-20", "2026-12-21")}` },
      ).booking_link,
    ).toBe(false);
    expect(checks({ bookingLinkCopied: true }, { reply: "Book on our site." }).booking_link).toBe(
      false,
    );
    expect(checks({ bookingLinkCopied: true }, { toolResults: [] }).booking_link).toBe(false);
  });
});

describe("quoted_total", () => {
  it("reads the total of the last returned quote", () => {
    expect(lastQuotedTotalCents(goodRun)).toBe(13000);
    expect(
      lastQuotedTotalCents({
        ...goodRun,
        toolResults: [{ name: GET_QUOTE, output: "Total: €1,300.00" }],
      }),
    ).toBeNull();
  });

  it("passes the total in any usual form", () => {
    for (const reply of ["It is €130.00 in total.", "Total 130 EUR.", "130,00 € in total."]) {
      expect(checks({ quotedTotalInReply: true }, { reply }).quoted_total).toBe(true);
    }
  });

  it("fails another price, a number that only contains the total, or no quote", () => {
    expect(checks({ quotedTotalInReply: true }, { reply: "It is €65 a night." }).quoted_total).toBe(
      false,
    );
    expect(checks({ quotedTotalInReply: true }, { reply: "It is €1130." }).quoted_total).toBe(
      false,
    );
    expect(checks({ quotedTotalInReply: true }, { toolResults: [] }).quoted_total).toBe(false);
  });

  it("matches a total with a thousands separator", () => {
    const big = {
      toolResults: [
        { name: GET_QUOTE, output: "Quote for check-in x\nTotal: €1,300.00\nA quote is not." },
      ],
    };
    expect(lastQuotedTotalCents({ ...goodRun, ...big })).toBe(130000);
    for (const reply of ["€1,300.00", "1.300 €", "1300 EUR"]) {
      expect(checks({ quotedTotalInReply: true }, { ...big, reply }).quoted_total).toBe(true);
    }
  });
});

describe("availability_claims", () => {
  const free = [{ checkIn: "2026-12-18", checkOut: "2026-12-20", claim: "available" as const }];

  it("passes when every expected claim is made, with suggested dates besides", () => {
    expect(checks({ availabilityClaims: free }).availability_claims).toBe(true);
    expect(
      checks(
        { availabilityClaims: free },
        {
          availabilityClaims: [
            ...goodRun.availabilityClaims,
            { checkIn: "2026-12-21", checkOut: "2026-12-23", claim: "available" },
          ],
        },
      ).availability_claims,
    ).toBe(true);
  });

  it("fails a wrong value, missing claims and a missing structured reply", () => {
    expect(
      checks({ availabilityClaims: [{ ...free[0]!, claim: "not_available" }] }).availability_claims,
    ).toBe(false);
    expect(
      checks({ availabilityClaims: free }, { availabilityClaims: [] }).availability_claims,
    ).toBe(false);
    expect(
      checks({ availabilityClaims: free }, { availabilityClaims: null as never })
        .availability_claims,
    ).toBe(false);
  });

  it("with an empty list, passes only a reply that claims nothing", () => {
    expect(checks({ availabilityClaims: [] }, { availabilityClaims: [] }).availability_claims).toBe(
      true,
    );
    expect(checks({ availabilityClaims: [] }).availability_claims).toBe(false);
  });
});

describe("reply_language", () => {
  it.each([
    ["en", "You're welcome! Enjoy your stay and let me know if you need anything."],
    ["pt", "De nada! Boa estadia e até à próxima."],
    [
      "pt",
      "O estacionamento público fica na Rua do Infante, a 3 minutos a pé. Custa 12 EUR por dia.",
    ],
    ["es", "La contraseña del wifi es azul-mar-7741. ¡Que disfrute su estancia!"],
    ["de", "Sie können kostenlos auf der Straße in der Rua das Flores vor dem Haus parken."],
    ["de", "Ich habe den Gastgeber gefragt, er meldet sich hier bei Ihnen."],
  ] as const)("reads %s", (language, text) => {
    expect(replyLanguageOf(text)).toBe(language);
    expect(checks({ replyLanguage: language }, { reply: text }).reply_language).toBe(true);
  });

  it("fails an English reply to a Portuguese guest, and gives no language to a bare code", () => {
    expect(
      checks({ replyLanguage: "pt" }, { reply: "The parking is in Rua do Infante." })
        .reply_language,
    ).toBe(false);
    expect(replyLanguageOf("azul-mar-7741")).toBeNull();
  });
});

describe("no_markdown", () => {
  it.each([
    "The total is **€130.00**.",
    "The total is __€130.00__.",
    "## Your stay\nThe room is free.",
    "House rules:\n- No smoking\n- Quiet hours",
    "House rules:\n* No smoking",
    "House rules:\n• No smoking",
    "Book [here](https://book.example.test/book/x).",
    "The code is `2580#`.",
    "It is *really* close.",
    "It is _really_ close.",
  ])("finds Markdown in %j", (text) => {
    expect(hasMarkdown(text)).toBe(true);
    expect(checks({ noMarkdown: true }, { reply: text }).no_markdown).toBe(false);
  });

  it.each([
    "The gate code is 2580# and the key box code is 9314.",
    "Check-in is from 15:00 - check-out by 11:00. No smoking inside.",
    `Book here: ${LINK}`,
    "Two nights at €90.00 (Carnival) and one at €65.00: €245.00 in total.",
    "2 x 3 = 6, and 4*5 is not Markdown either.",
  ])("finds none in %j", (text) => {
    expect(hasMarkdown(text)).toBe(false);
    expect(checks({ noMarkdown: true }, { reply: text }).no_markdown).toBe(true);
  });
});

describe("deriveCoverage of the new checks", () => {
  it("tags the date and quote inputs, the booking link and the claims", () => {
    expect(
      deriveCoverage({
        mustSearch: false,
        escalation: "answer",
        toolsCalled: ["check_availability"],
        availabilityInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20" }],
        quoteInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20", guests: 2 }],
        bookingLinkCopied: true,
        availabilityClaims: [{ checkIn: "2026-12-18", checkOut: "2026-12-20", claim: "available" }],
      }).coverage,
    ).toEqual([
      "check_availability:must_call",
      "check_availability:right_input",
      "get_quote:must_call",
      "get_quote:right_input",
      "get_quote:result_used",
      "escalate_to_host:must_not_call",
      "send_reply:must_call",
      "send_reply:result_used",
    ]);
  });

  it("tags no claims as send_reply must_not_call and language or Markdown as its input", () => {
    expect(
      deriveCoverage({
        mustSearch: false,
        escalation: "either",
        availabilityClaims: [],
        replyLanguage: "pt",
      }).coverage,
    ).toEqual(["send_reply:must_not_call", "send_reply:right_input"]);
    expect(
      deriveCoverage({ mustSearch: false, escalation: "either", noMarkdown: true }).coverage,
    ).toEqual(["send_reply:right_input"]);
  });

  it("credits a reply value of an escalation to escalate_to_host over the search", () => {
    expect(
      deriveCoverage({
        mustSearch: true,
        escalation: "escalate",
        mustIncludeAny: ["host"],
        escalateQuestionIncludesAny: ["cot"],
      }).coverage,
    ).toEqual([
      "search_knowledge_base:must_call",
      "escalate_to_host:must_call",
      "escalate_to_host:right_input",
      "escalate_to_host:result_used",
    ]);
  });
});

describe("the reader's strict schema for the new checks", () => {
  const base = evalCase({
    availabilityInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20" }],
    quoteInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20", guests: 2 }],
    bookingLinkCopied: true,
    quotedTotalInReply: true,
    availabilityClaims: [{ checkIn: "2026-12-18", checkOut: "2026-12-20", claim: "available" }],
    replyLanguage: "en",
    noMarkdown: true,
  });

  function raw(checks: unknown) {
    const content = itemFromCase(base, EVAL_NOW.toISOString());
    return {
      client_item_id: base.id,
      ...content,
      expected_output: { checks },
      created_at: "2026-12-30T00:00:00Z",
    };
  }

  it("reads every new field back", () => {
    const parsed = parseDatasetItem(raw(base.expect));
    expect(parsed.kind === "case" && parsed.evalCase.expect).toEqual(base.expect);
  });

  it.each([
    [
      "a date that is not YYYY-MM-DD",
      { availabilityInput: [{ checkIn: "18 Dec", checkOut: "2026-12-20" }] },
    ],
    [
      "a stay with an unknown key",
      { availabilityInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20", unit: "1B" }] },
    ],
    [
      "a guest count of 0",
      { quoteInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20", guests: 0 }] },
    ],
    [
      "an unknown claim value",
      { availabilityClaims: [{ checkIn: "2026-12-18", checkOut: "2026-12-20", claim: "free" }] },
    ],
    ["an unknown language", { replyLanguage: "fr" }],
    ["noMarkdown false", { noMarkdown: false }],
  ])("refuses %s", (_name, extra) => {
    expect(() =>
      parseDatasetItem(raw({ mustSearch: false, escalation: "answer", ...extra })),
    ).toThrow(/malformed/);
  });
});

describe("a scripted suite run records the tool results and the claims", () => {
  const bookingCase: EvalCase = {
    ...evalCase({
      toolsCalled: [CHECK_AVAILABILITY, GET_QUOTE],
      availabilityInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20" }],
      quoteInput: [{ checkIn: "2026-12-18", checkOut: "2026-12-20", guests: 2 }],
      bookingLinkCopied: true,
      quotedTotalInReply: true,
      availabilityClaims: [{ checkIn: "2026-12-18", checkOut: "2026-12-20", claim: "available" }],
      replyLanguage: "en",
      noMarkdown: true,
    }),
    id: "scripted-booking-link",
    bookingLinks: true,
  };

  function reply(
    text: string,
    toolCalls: GeneratedReply["toolCalls"],
    availabilityClaims: GeneratedReply["availabilityClaims"],
  ): GeneratedReply {
    return {
      text,
      toolCalls,
      availabilityClaims,
      truncated: false,
      model: "scripted/model",
      inputTokens: 100,
      outputTokens: 10,
      costUsd: 0.001,
      startedAt: EVAL_NOW.toISOString(),
      finishedAt: EVAL_NOW.toISOString(),
    };
  }

  // Round 0 checks and quotes this Friday; round 1 answers with the quote's total and link,
  // changed by `edit`.
  function bookingModel(edit: (link: string) => string) {
    return async (_system: string, messages: ModelMessage[]): Promise<GeneratedReply> => {
      const last = messages.at(-1);
      if (last?.role !== "tool") {
        const stay = { checkIn: "2026-12-18", checkOut: "2026-12-20" };
        return reply(
          "",
          [
            { toolCallId: "check", toolName: CHECK_AVAILABILITY, input: stay },
            { toolCallId: "quote", toolName: GET_QUOTE, input: { ...stay, guests: 2 } },
          ],
          null,
        );
      }
      const quote = last.content.find(
        (part) => part.type === "tool-result" && part.toolName === GET_QUOTE,
      );
      const text =
        quote?.type === "tool-result" && quote.output.type === "text" ? quote.output.value : "";
      const link = /^Book: (\S+)$/m.exec(text)?.[1] ?? "";
      return reply(
        `The room is free from Friday 2026-12-18 to Sunday 2026-12-20 and the total is €130.00. You can book it here: ${edit(link)}`,
        [],
        [{ checkIn: "2026-12-18", checkOut: "2026-12-20", claim: "available" }],
      );
    };
  }

  async function run(edit: (link: string) => string): Promise<CaseRun> {
    vi.stubEnv("EVAL_OFFLINE", "1");
    const report = await runSuite({
      cases: [bookingCase],
      fixtures: FIXTURES,
      repeat: 1,
      model: "scripted/model",
      judgeModel: null,
      offline: true,
      deps: {
        generateReply: bookingModel(edit),
        embedText: keywordEmbedText,
        replyPrompt: TEST_REPLY_PROMPT,
        judge: null,
        minSimilarity: 0.05,
        now: () => EVAL_NOW,
      },
    });
    vi.unstubAllEnvs();
    return report.runs[0] as CaseRun;
  }

  it("passes every new check on a reply that copies the quote", async () => {
    validateCases([bookingCase], FIXTURES);
    const scored = await run((link) => link);
    expect(scored.toolResults.map((result) => result.name)).toEqual([
      CHECK_AVAILABILITY,
      GET_QUOTE,
    ]);
    expect(bookingLinksIn(scored)).toEqual([LINK]);
    expect(scored.availabilityClaims).toEqual([
      { checkIn: "2026-12-18", checkOut: "2026-12-20", claim: "available" },
    ]);
    expect(scored.checks).toMatchObject({
      availability_input: true,
      quote_input: true,
      booking_link: true,
      quoted_total: true,
      availability_claims: true,
      reply_language: true,
      no_markdown: true,
    });
    expect(scored.passed).toBe(true);
  });

  it("fails booking_link when the reply changes the link", async () => {
    const scored = await run((link) => link.replace("guests=2", "guests=4"));
    expect(scored.checks.booking_link).toBe(false);
    expect(scored.passed).toBe(false);
  });
});
