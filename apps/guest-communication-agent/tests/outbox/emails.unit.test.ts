import { describe, expect, it } from "vitest";
import {
  type BookingEmailContext,
  guestBookingConfirmedEmail,
  guestBookingCancelledEmail,
  guestBookingRefundedEmail,
  guestHostAnswerEmail,
  hostBookingConflictEmail,
  hostIcalFeedFailingEmail,
  hostNewBookingEmail,
  hostNewQuestionEmail,
  hostPayoutBlockedEmail,
  hostKbReviewEmail,
  hostQuestionsWaitingEmail,
  hostQuotaWarningEmail,
  hostRefundDisputedEmail,
} from "@/outbox/emails";

const hostCtx = {
  recipients: ["owner@test.local", "staff@test.local"],
  tenantName: "Casa <Sol> & Mar",
  question: `Is there a "crib"?`,
  unitName: "Unit 'A'",
  questionStatus: "open",
  direct: false,
};

const guestCtx = {
  recipient: "guest@test.local",
  hostName: "Casa <Sol>",
  conversationId: "00000000-0000-0000-0004-00000000000a",
  unitId: "00000000-0000-0000-0002-00000000000a",
  unitName: "Unit A",
  readAt: null,
};

describe("hostNewQuestionEmail", () => {
  it("goes to every member and links to the inbox", () => {
    const email = hostNewQuestionEmail(hostCtx, "https://app.test");
    expect(email.to).toEqual(["owner@test.local", "staff@test.local"]);
    expect(email.subject).toBe("New guest question for Casa <Sol> & Mar");
    expect(email.text).toContain(`Is there a "crib"?`);
    expect(email.text).toContain("https://app.test/dashboard/inbox");
    expect(email.html).toContain('href="https://app.test/dashboard/inbox"');
  });

  it("escapes every value in the HTML and keeps it in the text", () => {
    const email = hostNewQuestionEmail(hostCtx, "https://app.test");
    expect(email.html).toContain("Is there a &quot;crib&quot;?");
    expect(email.html).toContain("Unit &#39;A&#39;");
    expect(email.html).not.toContain("<Sol>");
    expect(email.text).toContain("Unit 'A'");
  });

  it("shows a preview of the guest's message for a direct item", () => {
    const email = hostNewQuestionEmail(
      { ...hostCtx, direct: true, question: "Is there parking\nnear the flat?" },
      "https://app.test",
    );
    expect(email.text).toBe(
      "A guest sent you a message about Unit 'A'.\n\n" +
        'Message: "Is there parking near the flat?"\n\n' +
        "Answer it in your inbox: https://app.test/dashboard/inbox\n",
    );
    expect(email.html).toContain("<p>Message: &quot;Is there parking near the flat?&quot;</p>");
    for (const body of [email.subject, email.text, email.html]) {
      expect(body).not.toContain("Question:");
      expect(body).not.toContain("assistant");
    }
  });

  it.each([null, " \n\t "])("says only that there is a message when it is %j", (question) => {
    const email = hostNewQuestionEmail({ ...hostCtx, direct: true, question }, "https://app.test");
    expect(email.text).toBe(
      "A guest sent you a message about Unit 'A'.\n\n" +
        "Answer it in your inbox: https://app.test/dashboard/inbox\n",
    );
    expect(email.html).not.toContain("Message:");
  });

  it.each([
    ["collapses whitespace", "  Hi,\r\n\n is\tthere   parking? ", '"Hi, is there parking?"'],
    ["keeps 140 characters", `${"a".repeat(135)} bcde`, `"${"a".repeat(135)} bcde"`],
    ["cuts 141 at the last full word", `${"a".repeat(135)} bcdef`, `"${"a".repeat(135)}..."`],
    ["keeps a word that ends at 140", `${"a".repeat(135)} bcde f`, `"${"a".repeat(135)} bcde..."`],
    ["cuts one long word at 140", "a".repeat(200), `"${"a".repeat(140)}..."`],
    ["never splits an emoji", "\u{1F600}".repeat(141), `"${"\u{1F600}".repeat(140)}..."`],
  ])("preview: %s", (_name, question, expected) => {
    const email = hostNewQuestionEmail({ ...hostCtx, direct: true, question }, "https://app.test");
    expect(email.text).toContain(`\n\nMessage: ${expected}\n\n`);
  });

  it("escapes the preview in the HTML only", () => {
    const question = '<script>alert("x")</script>';
    const email = hostNewQuestionEmail({ ...hostCtx, direct: true, question }, "https://app.test");
    expect(email.text).toContain(`Message: "${question}"`);
    expect(email.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(email.html).not.toContain("<script>");
  });

  it("does not double a trailing slash", () => {
    const email = hostNewQuestionEmail(hostCtx, "https://app.test/");
    expect(email.text).toContain("https://app.test/dashboard/inbox");
    expect(email.text).not.toContain("//dashboard");
  });
});

describe("hostKbReviewEmail", () => {
  const ctx = {
    recipients: ["owner@test.local", "staff@test.local"],
    dueCount: 1,
    entries: [{ title: "Parking", propertyName: "Sea House" }],
  };

  it("lists the entry with its property and links to the knowledge base page", () => {
    const email = hostKbReviewEmail(ctx, "https://app.test/");
    expect(email.to).toEqual(["owner@test.local", "staff@test.local"]);
    expect(email.subject).toBe("1 knowledge base entry to review");
    expect(email.text).toContain("\n\nParking, Sea House\n\n");
    expect(email.text).toContain("Review your knowledge base: https://app.test/dashboard/kb\n");
    expect(email.html).toContain(
      '<a href="https://app.test/dashboard/kb">Review your knowledge base</a>',
    );
  });

  it("counts every entry due in the subject, also those not listed", () => {
    const entries = Array.from({ length: 10 }, (_, i) => ({
      title: `Entry ${i + 1}.`,
      propertyName: "Sea House",
    }));
    const email = hostKbReviewEmail({ ...ctx, dueCount: 12, entries }, "https://app.test");
    expect(email.subject).toBe("12 knowledge base entries to review");
    const titles = entries.map((entry) => entry.title);
    expect(email.text.match(/Entry \d+\./g)).toEqual(titles);
    expect(email.html.match(/Entry \d+\./g)).toEqual(titles);
  });

  it("escapes every value in the HTML", () => {
    const entries = [{ title: "<b>Parking</b>", propertyName: "Sea & <i>Sun</i>" }];
    const email = hostKbReviewEmail({ ...ctx, entries }, "https://app.test");
    expect(email.html).toContain("&lt;b&gt;Parking&lt;/b&gt;, Sea &amp; &lt;i&gt;Sun&lt;/i&gt;");
    expect(email.html).not.toContain("<b>");
    expect(email.html).not.toContain("<i>");
  });
});

describe("hostQuestionsWaitingEmail", () => {
  const NOW = new Date("2026-12-16T12:00:00Z");
  const waitingFor = (ms: number, question = "Is there a crib?") => ({
    question,
    unitName: "Unit A",
    createdAt: new Date(NOW.getTime() - ms).toISOString(),
    conversationId: "conversation-1",
    guestMessage: null as string | null,
  });
  const directFor = (ms: number, conversationId: string, guestMessage: string | null) => ({
    ...waitingFor(ms, "New message from the guest"),
    conversationId,
    guestMessage,
  });
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;
  const ctx = {
    recipients: ["owner@test.local", "staff@test.local"],
    guestCount: 1,
    questions: [waitingFor(5 * HOUR)],
  };

  it("lists the question with its unit and wait, and links to the inbox", () => {
    const email = hostQuestionsWaitingEmail(ctx, "https://app.test/", NOW);
    expect(email.to).toEqual(["owner@test.local", "staff@test.local"]);
    expect(email.subject).toBe("A guest is waiting for your answer");
    expect(email.text).toBe(
      "Unit A, waiting 5 hours: Is there a crib?\n\n" +
        "Answer in your Inbox: https://app.test/dashboard/inbox\n",
    );
    expect(email.html).toContain(
      '<a href="https://app.test/dashboard/inbox">Answer in your Inbox</a>',
    );
  });

  it("links an agent question to its conversation, unquoted", () => {
    const email = hostQuestionsWaitingEmail(ctx, "https://app.test", NOW);
    expect(email.html).toBe(
      '<p><a href="https://app.test/dashboard/inbox/conversation-1">Unit A, waiting 5 hours: Is there a crib?</a></p>\n' +
        '<p><a href="https://app.test/dashboard/inbox">Answer in your Inbox</a></p>',
    );
  });

  it("lists each direct message with its own preview and link", () => {
    const questions = [
      directFor(12 * HOUR, "conversation-1", "Is there parking near the flat?"),
      directFor(11 * HOUR, "conversation-2", "Can we check in at 13:00?"),
    ];
    const email = hostQuestionsWaitingEmail(
      { ...ctx, guestCount: 2, questions },
      "https://app.test/",
      NOW,
    );
    expect(email.text).toBe(
      'Unit A, waiting 12 hours: "Is there parking near the flat?"\n' +
        'Unit A, waiting 11 hours: "Can we check in at 13:00?"\n\n' +
        "Answer in your Inbox: https://app.test/dashboard/inbox\n",
    );
    expect(email.html).toBe(
      '<p><a href="https://app.test/dashboard/inbox/conversation-1">Unit A, waiting 12 hours: &quot;Is there parking near the flat?&quot;</a></p>\n' +
        '<p><a href="https://app.test/dashboard/inbox/conversation-2">Unit A, waiting 11 hours: &quot;Can we check in at 13:00?&quot;</a></p>\n' +
        '<p><a href="https://app.test/dashboard/inbox">Answer in your Inbox</a></p>',
    );
  });

  it.each([null, "  \n "])("shows the fixed text when the direct message is %j", (message) => {
    const email = hostQuestionsWaitingEmail(
      { ...ctx, questions: [directFor(HOUR, "conversation-2", message)] },
      "https://app.test",
      NOW,
    );
    expect(email.text).toContain("Unit A, waiting 1 hour: New message from the guest\n");
    expect(email.html).toContain(
      '<a href="https://app.test/dashboard/inbox/conversation-2">Unit A, waiting 1 hour: New message from the guest</a>',
    );
  });

  it("cuts a long preview and escapes it in the HTML only", () => {
    const script = '<script>alert("x")</script>';
    const email = hostQuestionsWaitingEmail(
      { ...ctx, questions: [directFor(HOUR, "conversation-1", `${script} ${"a".repeat(140)}`)] },
      "https://app.test",
      NOW,
    );
    expect(email.text).toContain(`waiting 1 hour: "${script}..."\n`);
    expect(email.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;...");
    expect(email.html).not.toContain("<script>");
  });

  it("counts guests, not questions, in the subject", () => {
    const questions = [waitingFor(5 * HOUR), waitingFor(4 * HOUR), waitingFor(3 * HOUR)];
    const subject = (guestCount: number) =>
      hostQuestionsWaitingEmail({ ...ctx, guestCount, questions }, "https://app.test", NOW).subject;
    expect(subject(1)).toBe("A guest is waiting for your answer");
    expect(subject(3)).toBe("3 guests are waiting for your answer");
  });

  it("lists only the oldest 10 questions, in order", () => {
    const questions = Array.from({ length: 12 }, (_, i) =>
      waitingFor((20 - i) * HOUR, `Question ${i + 1}.`),
    );
    const email = hostQuestionsWaitingEmail({ ...ctx, questions }, "https://app.test", NOW);
    expect(email.text.match(/Question \d+\./g)).toEqual(
      Array.from({ length: 10 }, (_, i) => `Question ${i + 1}.`),
    );
    expect(email.html.match(/Question \d+\./g)).toHaveLength(10);
  });

  it.each([
    [-5 * MINUTE, "waiting less than a minute"],
    [MINUTE - 1, "waiting less than a minute"],
    [MINUTE, "waiting 1 minute"],
    [HOUR - 1, "waiting 59 minutes"],
    [HOUR, "waiting 1 hour"],
    [DAY - 1, "waiting 23 hours"],
    [DAY, "waiting 1 day"],
    [3 * DAY - 1, "waiting 2 days"],
  ])("a wait of %i ms reads %s", (ms, expected) => {
    const email = hostQuestionsWaitingEmail(
      { ...ctx, questions: [waitingFor(ms)] },
      "https://app.test",
      NOW,
    );
    expect(email.text).toContain(`Unit A, ${expected}: Is there a crib?`);
  });

  it("names a deleted unit and escapes every value in the HTML", () => {
    const email = hostQuestionsWaitingEmail(
      {
        ...ctx,
        questions: [
          { ...waitingFor(HOUR, "A <b>crib</b>?"), unitName: null },
          { ...waitingFor(HOUR), unitName: "Unit <A>" },
        ],
      },
      "https://app.test",
      NOW,
    );
    expect(email.text).toContain("Deleted unit, waiting 1 hour: A <b>crib</b>?");
    expect(email.html).toContain("A &lt;b&gt;crib&lt;/b&gt;?");
    expect(email.html).toContain("Unit &lt;A&gt;");
    expect(email.html).not.toContain("<b>");
  });
});

describe("guestHostAnswerEmail", () => {
  it("goes to the guest and links to the unit's chat", () => {
    const email = guestHostAnswerEmail(guestCtx, "https://app.test");
    expect(email.to).toEqual(["guest@test.local"]);
    expect(email.subject).toBe("Casa <Sol> sent you a message");
    expect(email.text).toBe(
      `Casa <Sol> sent you a message about Unit A.\n\nRead it in the chat: https://app.test/stay/${guestCtx.unitId}\n`,
    );
    expect(email.html).toContain("Casa &lt;Sol&gt;");
  });

  it("links to the conversation when the unit is gone", () => {
    const email = guestHostAnswerEmail(
      { ...guestCtx, unitId: null, unitName: null },
      "https://app.test/",
    );
    expect(email.text).toContain(`https://app.test/chats/${guestCtx.conversationId}`);
    expect(email.html).toContain(`href="https://app.test/chats/${guestCtx.conversationId}"`);
  });
});

describe("hostQuotaWarningEmail", () => {
  const quotaCtx = {
    recipients: ["owner@test.local", "staff@test.local"],
    tenantName: "Casa <Sol>",
    used: 400,
    included: 500,
    overagePercent: 10,
  };

  it("goes to every member with the counts and links to the dashboard", () => {
    const email = hostQuotaWarningEmail(quotaCtx, "https://app.test/");
    expect(email.to).toEqual(["owner@test.local", "staff@test.local"]);
    expect(email.subject).toBe("Casa <Sol> has used 80 percent of its AI replies this month");
    expect(email.text).toContain("400 of 500");
    expect(email.text).toContain("10 percent overage");
    expect(email.text).toContain("https://app.test/dashboard\n");
    expect(email.html).toContain('href="https://app.test/dashboard"');
    expect(email.html).toContain("Casa &lt;Sol&gt;");
  });

  it("states the month's own overage percent", () => {
    const email = hostQuotaWarningEmail({ ...quotaCtx, overagePercent: 25 }, "https://app.test/");
    expect(email.text).toContain("A 25 percent overage");
    expect(email.text).not.toContain("10 percent");
    expect(email.html).toContain("A 25 percent overage");
  });

  it("has no overage sentence when the month has no overage", () => {
    const email = hostQuotaWarningEmail({ ...quotaCtx, overagePercent: 0 }, "https://app.test/");
    expect(email.text).not.toContain("overage");
    expect(email.text).toContain(
      "At the limit the assistant asks guests to wait for your personal reply.",
    );
  });
});

describe("hostIcalFeedFailingEmail", () => {
  const feedCtx = {
    recipients: ["owner@test.local"],
    tenantName: "Casa <Sol>",
    unitId: "00000000-0000-0000-0002-00000000000a",
    unitName: "Unit <A>",
    source: "airbnb",
    feedHost: "www.airbnb.com",
    lastError: "The calendar answered with HTTP 500.",
    failingSince: "2026-12-14T10:00:00Z",
    consecutiveFailures: 9,
    degradedSince: null,
  };
  const NOW = new Date("2026-12-16T12:00:00Z");

  it("goes to the owners, names the source and host and links to the unit", () => {
    const email = hostIcalFeedFailingEmail(feedCtx, "https://app.test/", NOW);
    expect(email.to).toEqual(["owner@test.local"]);
    expect(email.subject).toBe("A calendar for Unit <A> has not synced for 24 hours");
    expect(email.text).toContain("The Airbnb calendar (www.airbnb.com)");
    expect(email.text).toContain("since 2026-12-14 10:00 UTC");
    expect(email.text).toContain("Last error: The calendar answered with HTTP 500.");
    expect(email.text).toContain(`https://app.test/dashboard/units/${feedCtx.unitId}\n`);
    expect(email.html).toContain(`href="https://app.test/dashboard/units/${feedCtx.unitId}"`);
    expect(email.html).toContain("Unit &lt;A&gt;");
  });

  it("never contains a feed URL, only the host", () => {
    const email = hostIcalFeedFailingEmail(feedCtx, "https://app.test", NOW);
    for (const part of [email.subject, email.text, email.html]) {
      expect(part).not.toContain("https://www.airbnb.com");
      expect(part).not.toContain("/calendar/");
    }
  });

  it("says some events could not be read for a degraded feed without failures", () => {
    const email = hostIcalFeedFailingEmail(
      {
        ...feedCtx,
        consecutiveFailures: 0,
        lastError: "Some events in this calendar could not be read.",
        degradedSince: "2026-12-15T08:30:00Z",
      },
      "https://app.test",
      NOW,
    );
    expect(email.subject).toBe(
      "Some events in a calendar for Unit <A> could not be read for 24 hours",
    );
    expect(email.text).toContain(
      "Some events in the Airbnb calendar (www.airbnb.com) linked to Unit <A> could not be read since 2026-12-15 08:30 UTC.",
    );
    expect(email.text).toContain(
      "Guests are told the host will confirm dates until this is fixed.",
    );
    expect(email.text).toContain("Last error: Some events in this calendar could not be read.");
    expect(email.text).toContain(`https://app.test/dashboard/units/${feedCtx.unitId}\n`);
    for (const part of [email.subject, email.text, email.html]) {
      expect(part).not.toContain("https://www.airbnb.com");
      expect(part).not.toContain("/calendar/");
    }
  });

  it("keeps the failing wording for a failing feed degraded for less than 24 hours", () => {
    const email = hostIcalFeedFailingEmail(
      { ...feedCtx, degradedSince: "2026-12-16T08:00:00Z" },
      "https://app.test",
      NOW,
    );
    expect(email.subject).toBe("A calendar for Unit <A> has not synced for 24 hours");
    expect(email.text).toContain("since 2026-12-14 10:00 UTC");
  });

  it("uses the degraded wording when a fetch fails on a feed degraded for 24 hours", () => {
    const email = hostIcalFeedFailingEmail(
      {
        ...feedCtx,
        consecutiveFailures: 1,
        failingSince: "2026-12-16T11:50:00Z",
        degradedSince: "2026-12-15T08:30:00Z",
      },
      "https://app.test",
      NOW,
    );
    expect(email.subject).toBe(
      "Some events in a calendar for Unit <A> could not be read for 24 hours",
    );
    expect(email.text).toContain("could not be read since 2026-12-15 08:30 UTC");
    expect(email.text).not.toContain("has not synced");
    expect(email.text).not.toContain("2026-12-16 11:50");
  });

  it("says the external calendar for a feed from Other", () => {
    const failing = hostIcalFeedFailingEmail(
      { ...feedCtx, source: "other" },
      "https://app.test",
      NOW,
    );
    expect(failing.text).toContain("The external calendar (www.airbnb.com)");
    expect(failing.text).not.toContain("an external");

    const degraded = hostIcalFeedFailingEmail(
      {
        ...feedCtx,
        source: "other",
        consecutiveFailures: 0,
        degradedSince: "2026-12-15T08:30:00Z",
      },
      "https://app.test",
      NOW,
    );
    expect(degraded.text).toContain("Some events in the external calendar");
    expect(degraded.text).not.toContain("an external");

    const unknown = hostIcalFeedFailingEmail(
      { ...feedCtx, source: "ics" },
      "https://app.test",
      NOW,
    );
    expect(unknown.text).toContain("The external calendar");
  });
});

const bookingCtx: BookingEmailContext = {
  bookingStatus: "confirmed",
  guestEmail: "guest@test.local",
  guestName: "Guest <X>",
  hostRecipients: ["owner@test.local", "staff@test.local"],
  tenantName: "Casa Sol",
  unitName: "Unit <A> & 'B'",
  propertyAddress: "Rua A 1, Lisbon",
  startDate: "2027-01-05",
  endDate: "2027-01-07",
  checkInTime: "15:00:00",
  checkOutTime: "11:00:00",
  guestsCount: 2,
  totalCents: 40002,
  currency: "EUR",
  bookingPath: "/trips/00000000-0000-0000-000b-0000000000b1",
};

const STRIPE_ID = /\b(cs|pi|ch|evt)_/;

function allText(email: { subject: string; text: string; html: string }): string {
  return `${email.subject}\n${email.text}\n${email.html}`;
}

describe("guestBookingConfirmedEmail", () => {
  const guestCtx = { ...bookingCtx, guestEmail: "guest@test.local" };

  it("goes to the guest with the stay and links to the trip", () => {
    const email = guestBookingConfirmedEmail(guestCtx, "https://app.test/");
    expect(email.to).toEqual(["guest@test.local"]);
    expect(email.subject).toBe("Your stay at Unit <A> & 'B' is confirmed");
    expect(email.text).toContain("Check-in: Tue, 5 Jan 2027, from 15:00");
    expect(email.text).toContain("Check-out: Thu, 7 Jan 2027, by 11:00");
    expect(email.text).toContain("Guests: 2 guests");
    expect(email.text).toContain("Total paid: €400.02");
    expect(email.text).toContain("Address: Rua A 1, Lisbon");
    expect(email.text).toContain("https://app.test/trips/00000000-0000-0000-000b-0000000000b1");
    expect(email.html).toContain(
      'href="https://app.test/trips/00000000-0000-0000-000b-0000000000b1"',
    );
  });

  it("omits the times and the address when the unit has none", () => {
    const email = guestBookingConfirmedEmail(
      { ...guestCtx, checkInTime: null, checkOutTime: null, propertyAddress: null },
      "https://app.test",
    );
    expect(email.text).toContain("Check-in: Tue, 5 Jan 2027\n");
    expect(email.text).toContain("Check-out: Thu, 7 Jan 2027\n");
    expect(email.text).not.toContain("Address");
    expect(email.text).not.toContain("from ");
  });

  it("formats whole amounts and other currencies from integer cents", () => {
    expect(
      guestBookingConfirmedEmail({ ...guestCtx, totalCents: 40000 }, "https://app.test").text,
    ).toContain("Total paid: €400.00");
    expect(
      guestBookingConfirmedEmail({ ...guestCtx, totalCents: 12345, currency: "USD" }, "x").text,
    ).toContain("Total paid: $123.45");
  });

  it("escapes the unit name in the HTML", () => {
    const email = guestBookingConfirmedEmail(guestCtx, "https://app.test");
    expect(email.html).toContain("Unit &lt;A&gt; &amp; &#39;B&#39;");
    expect(email.html).not.toContain("<A>");
  });

  it("never contains a Stripe id", () => {
    expect(allText(guestBookingConfirmedEmail(guestCtx, "https://app.test"))).not.toMatch(
      STRIPE_ID,
    );
  });
});

describe("hostNewBookingEmail", () => {
  it("goes to every member with the dates and links to the bookings list", () => {
    const email = hostNewBookingEmail(bookingCtx, "https://app.test");
    expect(email.to).toEqual(["owner@test.local", "staff@test.local"]);
    expect(email.subject).toBe("New booking: Unit <A> & 'B', Tue, 5 Jan 2027 to Thu, 7 Jan 2027");
    expect(email.text).toContain("Guest <X> booked Unit <A> & 'B' and paid.");
    expect(email.text).toContain("Guests: 2 guests");
    expect(email.text).toContain("Total: €400.02");
    expect(email.text).toContain("https://app.test/dashboard/bookings");
    expect(email.html).toContain("Guest &lt;X&gt;");
  });

  it("says a guest when the guest has no name", () => {
    const email = hostNewBookingEmail(
      { ...bookingCtx, guestName: null, guestsCount: 1 },
      "https://app.test",
    );
    expect(email.text).toContain("A guest booked");
    expect(email.text).toContain("Guests: 1 guest\n");
  });

  it("never contains a Stripe id", () => {
    expect(allText(hostNewBookingEmail(bookingCtx, "https://app.test"))).not.toMatch(STRIPE_ID);
  });
});

describe("guestBookingRefundedEmail", () => {
  const refundCtx = {
    paymentStatus: "refunded",
    guestEmail: "guest@test.local",
    guestName: "Guest X",
    unitName: "Unit <A> & 'B'",
    startDate: "2027-01-05",
    endDate: "2027-01-07",
    amountCents: 20000,
    currency: "EUR",
    stayPath: "/stay/00000000-0000-0000-0002-00000000000a",
    reason: "nights_taken",
  };

  it("tells the guest the booking could not be kept and the payment was refunded", () => {
    const email = guestBookingRefundedEmail(refundCtx, "https://app.test/");
    expect(email.to).toEqual(["guest@test.local"]);
    expect(email.subject).toBe("Your booking for Unit <A> & 'B' could not be kept");
    expect(email.text).toContain(
      "We could not keep your booking for Unit <A> & 'B', Tue, 5 Jan 2027 to Thu, 7 Jan 2027: " +
        "the nights were taken while your payment was being confirmed.",
    );
    expect(email.text).toContain("Your payment of €200.00 has been refunded in full.");
    expect(email.text).toContain("5 to 10 days");
    expect(email.text).toContain(
      "Pick other dates: https://app.test/stay/00000000-0000-0000-0002-00000000000a",
    );
    expect(email.html).toContain(
      'href="https://app.test/stay/00000000-0000-0000-0002-00000000000a"',
    );
    expect(email.html).toContain("Pick other dates");
  });

  it("formats other currencies from integer cents", () => {
    expect(
      guestBookingRefundedEmail({ ...refundCtx, amountCents: 12345, currency: "USD" }, "x").text,
    ).toContain("$123.45");
  });

  it("shows the amount of its context (what Stripe refunded)", () => {
    const text = guestBookingRefundedEmail({ ...refundCtx, amountCents: 19000 }, "x").text;
    expect(text).toContain("Your payment of €190.00 has been refunded in full.");
    expect(text).not.toContain("€200.00");
  });

  const stay = "Unit <A> & 'B', Tue, 5 Jan 2027 to Thu, 7 Jan 2027";
  it.each([
    ["blocked_date_overlap", `We could not keep your booking for ${stay}: the nights were taken`],
    ["payment_mismatch", `We could not confirm your payment for ${stay}.`],
    ["booking_cancelled", `Your booking for ${stay} was cancelled.`],
    ["check_in_passed", `Your payment for ${stay} arrived after the check-in day.`],
    ["bookings_off", `Your host can no longer take bookings for ${stay}.`],
    ["host_cancelled", `Your host cancelled your stay at ${stay}.`],
    [null, `We could not keep your booking for ${stay}.`],
    ["something_new", `We could not keep your booking for ${stay}.`],
  ])("explains the refund reason %s", (reason, sentence) => {
    const email = guestBookingRefundedEmail({ ...refundCtx, reason }, "https://app.test");
    expect(email.text).toContain(sentence);
    expect(email.text).toContain("Your payment of €200.00 has been refunded in full.");
    if (reason !== "blocked_date_overlap") {
      expect(email.text).not.toContain("nights were taken");
    }
  });

  it("uses a refund subject after a host cancel", () => {
    const email = guestBookingRefundedEmail(
      { ...refundCtx, unitName: "Garden Apartment", reason: "host_cancelled" },
      "https://app.test",
    );
    expect(email.subject).toBe("Your refund for Garden Apartment has been sent");
  });

  it.each([["nights_taken"], [null]])("keeps the could-not-be-kept subject for %s", (reason) => {
    const email = guestBookingRefundedEmail(
      { ...refundCtx, unitName: "Garden Apartment", reason },
      "https://app.test",
    );
    expect(email.subject).toBe("Your booking for Garden Apartment could not be kept");
  });

  it("escapes the unit name in the HTML", () => {
    const email = guestBookingRefundedEmail(refundCtx, "https://app.test");
    expect(email.html).toContain("Unit &lt;A&gt; &amp; &#39;B&#39;");
    expect(email.html).not.toContain("<A>");
  });

  it("never contains a Stripe id", () => {
    expect(allText(guestBookingRefundedEmail(refundCtx, "https://app.test"))).not.toMatch(
      /\b(pi|ch|re|cs)_/,
    );
    expect(allText(guestBookingRefundedEmail(refundCtx, "https://app.test"))).not.toMatch(
      STRIPE_ID,
    );
  });
});

describe("hostPayoutBlockedEmail", () => {
  const ctx = {
    recipients: ["owner@test.local"],
    tenantName: "Tenant <A>",
    accountReady: false,
    waitingCount: 2,
  };

  it("asks the owners to finish Stripe setup and links the payouts page", () => {
    const email = hostPayoutBlockedEmail(ctx, "https://app.test/");
    expect(email.to).toEqual(["owner@test.local"]);
    expect(email.subject).toBe("Finish your Stripe setup to receive payouts");
    expect(email.text).toContain(
      "Tenant <A> has 2 payouts waiting because Stripe setup is not finished.",
    );
    expect(email.text).toContain("Payouts are sent automatically once setup is done.");
    expect(email.text).toContain("Open payouts: https://app.test/dashboard/payouts");
    expect(email.html).toContain('href="https://app.test/dashboard/payouts"');
    expect(email.html).toContain("Open payouts");
    expect(email.html).toContain("Tenant &lt;A&gt;");
  });

  it("says 1 payout in the singular", () => {
    expect(hostPayoutBlockedEmail({ ...ctx, waitingCount: 1 }, "x").text).toContain(
      "has 1 payout waiting",
    );
  });

  it("never contains a Stripe id or an em-dash", () => {
    const text = allText(hostPayoutBlockedEmail(ctx, "https://app.test"));
    expect(text).not.toMatch(STRIPE_ID);
    expect(text).not.toMatch(/\b(acct|ch|tr|pi)_/);
    expect(text).not.toContain(String.fromCharCode(0x2014));
  });
});

describe("guestBookingCancelledEmail", () => {
  const cancelCtx = {
    paymentStatus: "refunded",
    guestEmail: "guest@test.local",
    guestName: "Guest X",
    unitName: "Unit <A>",
    startDate: "2027-01-05",
    endDate: "2027-01-07",
    amountCents: 20000,
    currency: "EUR",
    stayPath: "/stay/00000000-0000-0000-0002-00000000000a",
    reason: "nights_taken",
  };

  it("tells the guest the host cancelled and the refund is on its way, never that it arrived", () => {
    const email = guestBookingCancelledEmail(
      { ...cancelCtx, paymentStatus: "refund_pending" },
      "https://app.test/",
    );
    expect(email.to).toEqual(["guest@test.local"]);
    expect(email.subject).toBe("Your stay at Unit <A> was cancelled");
    expect(email.text).toContain(
      "Your host had to cancel your stay at Unit <A>, Tue, 5 Jan 2027 to Thu, 7 Jan 2027. " +
        "Your refund of €200.00 is on its way.",
    );
    expect(email.text).not.toContain("has been refunded");
    expect(email.text).toContain("5 to 10 days");
    expect(email.text).toContain(
      "Pick other dates: https://app.test/stay/00000000-0000-0000-0002-00000000000a",
    );
    expect(email.html).toContain("Unit &lt;A&gt;");
  });
});

describe("hostBookingConflictEmail", () => {
  const booking = {
    bookingStatus: "confirmed",
    guestEmail: "guest@test.local",
    guestName: "Guest X",
    hostRecipients: ["owner@test.local", "staff@test.local"],
    tenantName: "Tenant A",
    unitName: "Unit A",
    propertyAddress: null,
    startDate: "2027-01-05",
    endDate: "2027-01-07",
    checkInTime: null,
    checkOutTime: null,
    guestsCount: 2,
    totalCents: 20000,
    currency: "EUR",
    bookingPath: "/trips/00000000-0000-0000-000b-0000000000b1",
  };
  const ical = {
    bookingId: "00000000-0000-0000-000b-0000000000b1",
    booking,
    conflictOpen: true,
    source: "booking",
    blockStart: "2027-01-06",
    blockEnd: "2027-01-09",
    reason: null,
    lateHold: false,
  };
  const link = "https://app.test/dashboard/bookings/00000000-0000-0000-000b-0000000000b1";
  const payment = { ...ical, source: null, blockStart: null, blockEnd: null };

  it("tells every member about a possible double booking from a calendar", () => {
    const email = hostBookingConflictEmail(ical, "https://app.test/");
    expect(email.to).toEqual(["owner@test.local", "staff@test.local"]);
    expect(email.subject).toBe("Possible double booking at Unit A");
    expect(email.text).toContain(
      "Possible double booking: Booking.com now shows Wed, 6 Jan 2027 to Sat, 9 Jan 2027 on " +
        "Unit A, which overlaps a booking made here by Guest X for Tue, 5 Jan 2027 to Thu, 7 Jan " +
        "2027. Open the booking to resolve it.",
    );
    expect(email.text).toContain(`Open the booking: ${link}`);
    expect(email.html).toContain(`href="${link}"`);
  });

  it("labels another calendar", () => {
    expect(hostBookingConflictEmail({ ...ical, source: "other" }, "x").text).toContain(
      "Possible double booking: Another calendar now shows",
    );
  });

  it.each([
    [
      "payment_mismatch",
      false,
      "A payment for Guest X's booking at Unit A, Tue, 5 Jan 2027 to Thu, 7 Jan 2027 did not match the booking. It is being refunded in full.",
      "A payment for Unit A is being refunded",
    ],
    [
      "booking_cancelled",
      false,
      "Guest X paid for Unit A, Tue, 5 Jan 2027 to Thu, 7 Jan 2027 after the booking was cancelled. The payment is being refunded in full.",
      "A payment for Unit A is being refunded",
    ],
    [
      "nights_taken",
      false,
      "Guest X paid for Unit A, Tue, 5 Jan 2027 to Thu, 7 Jan 2027 after the hold ended and the nights were no longer free. The payment is being refunded in full.",
      "A payment for Unit A is being refunded",
    ],
    [
      "blocked_date_overlap",
      false,
      "Guest X paid for Unit A, Tue, 5 Jan 2027 to Thu, 7 Jan 2027 after the hold ended and the nights were no longer free. The payment is being refunded in full.",
      "A payment for Unit A is being refunded",
    ],
    [
      "check_in_passed",
      false,
      "Guest X paid for Unit A, Tue, 5 Jan 2027 to Thu, 7 Jan 2027 after the check-in day had passed. The payment is being refunded in full.",
      "A payment for Unit A is being refunded",
    ],
    [
      "bookings_off",
      false,
      "Guest X paid for Unit A, Tue, 5 Jan 2027 to Thu, 7 Jan 2027 after the hold ended, while your account could not take bookings. The payment is being refunded in full.",
      "A payment for Unit A is being refunded",
    ],
    [
      "blocked_date_overlap",
      true,
      "Possible double booking: Guest X paid for Tue, 5 Jan 2027 to Thu, 7 Jan 2027 on Unit A after the hold ran out, and another calendar now blocks some of these nights. Open the booking to resolve it.",
      "Possible double booking at Unit A",
    ],
  ])("explains the payment conflict %s (late hold %s)", (reason, lateHold, text, subject) => {
    const email = hostBookingConflictEmail({ ...payment, reason, lateHold }, "https://app.test");
    expect(email.text).toContain(text);
    expect(email.subject).toBe(subject);
    expect(email.text).toContain(`Open the booking: ${link}`);
  });

  it("never carries a Stripe id, a feed URL or a UID", () => {
    const email = hostBookingConflictEmail(ical, "https://app.test");
    expect(`${email.text}${email.html}`).not.toMatch(/pi_|re_|ch_|\.ics|@/);
  });
});

describe("hostRefundDisputedEmail", () => {
  const ctx = {
    bookingId: "00000000-0000-0000-000b-0000000000b1",
    recipients: ["owner@test.local"],
    tenantName: "Tenant A",
    unitName: "Sea <View>",
    startDate: "2027-01-05",
    endDate: "2027-01-08",
  };

  it("tells the owners to handle the dispute in Stripe and links the booking", () => {
    const email = hostRefundDisputedEmail(ctx, "https://app.test/");
    expect(email.to).toEqual(["owner@test.local"]);
    expect(email.subject).toBe("A booking's payment is disputed");
    expect(email.text).toContain(
      "This booking's payment is disputed in Stripe. Handle it in the Stripe dashboard.",
    );
    expect(email.text).toContain("Sea <View>");
    expect(email.text).toContain(
      "https://app.test/dashboard/bookings/00000000-0000-0000-000b-0000000000b1",
    );
    expect(email.html).toContain("Sea &lt;View&gt;");
    expect(`${email.text}${email.html}`).not.toMatch(/\b(cs|pi|ch|re|acct)_/);
  });
});
