import { formatPrice } from "@/tenant-agent/prompt";

export interface HostQuestionContext {
  recipients: string[];
  tenantName: string;
  // The agent's question; for a direct item the guest's latest message, null when there is none.
  question: string | null;
  unitName: string | null;
  questionStatus: string;
  // A guest message sent on the Free plan, not a question from the assistant.
  direct: boolean;
}

export interface GuestAnswerContext {
  recipient: string | null;
  hostName: string;
  conversationId: string;
  unitId: string | null;
  unitName: string | null;
  readAt: string | null;
}

export interface HostQuotaContext {
  recipients: string[];
  tenantName: string;
  used: number;
  included: number;
  // The month's overage, frozen on its quota row.
  overagePercent: number;
}

export interface HostIcalFeedFailingContext {
  recipients: string[];
  tenantName: string;
  unitId: string;
  unitName: string;
  source: string;
  // The feed's host only: the URL may carry a private token.
  feedHost: string | null;
  lastError: string | null;
  failingSince: string;
  consecutiveFailures: number;
  // Since when the feed applies with unreadable events; null when every event was read.
  degradedSince: string | null;
}

export interface BookingEmailContext {
  bookingStatus: string;
  guestEmail: string | null;
  guestName: string | null;
  hostRecipients: string[];
  tenantName: string;
  unitName: string;
  propertyAddress: string | null;
  // ISO calendar dates of the property, [startDate, endDate).
  startDate: string;
  endDate: string;
  // Postgres time ("15:00:00") or null.
  checkInTime: string | null;
  checkOutTime: string | null;
  guestsCount: number;
  // Integer cents.
  totalCents: number;
  currency: string;
  bookingPath: string;
}

export interface BookingRefundEmailContext {
  paymentStatus: string;
  guestEmail: string | null;
  guestName: string | null;
  unitName: string;
  startDate: string;
  endDate: string;
  // What Stripe refunded (the payment's amount until the refund is recorded).
  amountCents: number;
  currency: string;
  stayPath: string;
  // Why the payment is refunded: the refund_requested or conflict reason, null when unknown.
  reason: string | null;
}

// What the host_booking_conflict email needs: the booking email context plus the conflict. An iCal
// conflict has source and block dates; a payment conflict (a booking_event) has a reason.
export interface BookingConflictEmailContext {
  bookingId: string;
  booking: BookingEmailContext;
  // false once the conflict was resolved (or a late hold's booking was cancelled since).
  conflictOpen: boolean;
  source: string | null;
  blockStart: string | null;
  blockEnd: string | null;
  reason: string | null;
  lateHold: boolean;
}

export interface HostPayoutBlockedContext {
  recipients: string[];
  tenantName: string;
  // Whether the Stripe account can take transfers now: the worker skips a stale email.
  accountReady: boolean;
  waitingCount: number;
}

// What the host_payment_check_stuck email needs: the booking's unit and stay, never a Stripe id.
export interface HostPaymentCheckStuckContext {
  bookingId: string;
  recipients: string[];
  tenantName: string;
  unitName: string;
  startDate: string;
  endDate: string;
  // false once a sweeper check succeeded since: the worker skips a resolved email.
  stillStuck: boolean;
}

// What the host_refund_disputed email needs: the booking's unit and stay, never a Stripe id.
export interface HostRefundDisputedContext {
  bookingId: string;
  recipients: string[];
  tenantName: string;
  unitName: string;
  startDate: string;
  endDate: string;
}

// What the host_questions_waiting digest needs, read at send time.
export interface HostQuestionsWaitingContext {
  recipients: string[];
  // Guests, not questions: one guest may have several open questions.
  guestCount: number;
  // The questions open now, oldest first.
  questions: {
    question: string;
    unitName: string | null;
    createdAt: string;
    conversationId: string;
    // The guest's latest message of a direct item; null for an agent question or when there is none.
    guestMessage: string | null;
  }[];
}

// What the host_kb_review email needs, read at send time. Never an entry's body.
export interface HostKbReviewContext {
  recipients: string[];
  // Every entry due for review now; entries lists at most 10 of them.
  dueCount: number;
  // Oldest confirmation first.
  entries: { title: string; propertyName: string }[];
}

export interface Email {
  to: string[];
  subject: string;
  text: string;
  html: string;
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

function baseUrl(webAppUrl: string): string {
  return webAppUrl.replace(/\/+$/, "");
}

// A paragraph with a link is a link as a whole.
type Paragraph = string | { text: string; link: string };

function htmlParagraph(paragraph: Paragraph): string {
  if (typeof paragraph === "string") {
    return `<p>${escapeHtml(paragraph)}</p>`;
  }
  return `<p><a href="${escapeHtml(paragraph.link)}">${escapeHtml(paragraph.text)}</a></p>`;
}

function htmlPage(paragraphs: Paragraph[], link: string, linkLabel: string): string {
  return [...paragraphs, { text: linkLabel, link }].map(htmlParagraph).join("\n");
}

const PREVIEW_MAX = 140;

// The guest's words in a host email: one quoted line of plain text, or null when nothing is left to
// show. Allowed for a direct message only, because the host needs to see the question and the email
// goes only to the tenant's own members. Keep it short and never log it.
function messagePreview(message: string | null): string | null {
  const text = (message ?? "").replace(/\s+/g, " ").trim();
  if (!text) {
    return null;
  }
  // Code points, so the cut never splits an emoji's surrogate pair.
  const chars = Array.from(text);
  if (chars.length <= PREVIEW_MAX) {
    return `"${text}"`;
  }
  const head = chars.slice(0, PREVIEW_MAX).join("");
  // The cut already falls between two words when the next character is a space.
  const lastSpace = chars[PREVIEW_MAX] === " " ? -1 : head.lastIndexOf(" ");
  return `"${(lastSpace > 0 ? head.slice(0, lastSpace) : head).trimEnd()}..."`;
}

// An agent question shows the agent's summary, a direct message its preview (messagePreview).
export function hostNewQuestionEmail(ctx: HostQuestionContext, webAppUrl: string): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard/inbox`;
  const where = ctx.unitName ? ` about ${ctx.unitName}` : "";
  const preview = ctx.direct ? messagePreview(ctx.question) : null;
  const paragraphs = ctx.direct
    ? [`A guest sent you a message${where}.`, ...(preview ? [`Message: ${preview}`] : [])]
    : [
        `A guest asked a question${where} that the assistant could not answer.`,
        `Question: ${ctx.question}`,
      ];
  return {
    to: ctx.recipients,
    subject: `New guest question for ${ctx.tenantName}`,
    text: `${paragraphs.join("\n\n")}\n\nAnswer it in your inbox: ${link}\n`,
    html: htmlPage(paragraphs, link, "Open your inbox"),
  };
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// "waiting 5 hours", rounded down. Mirrors apps/web/src/lib/waiting-text.ts.
function waitingText(since: string, now: Date): string {
  const waited = Math.max(0, now.getTime() - Date.parse(since));
  if (waited < MINUTE_MS) {
    return "waiting less than a minute";
  }
  const [unit, unitMs] =
    waited < HOUR_MS
      ? (["minute", MINUTE_MS] as const)
      : waited < DAY_MS
        ? (["hour", HOUR_MS] as const)
        : (["day", DAY_MS] as const);
  const format = new Intl.NumberFormat("en-GB", { style: "unit", unit, unitDisplay: "long" });
  return `waiting ${format.format(Math.floor(waited / unitMs))}`;
}

const WAITING_QUESTIONS_MAX = 10;

// Like hostNewQuestionEmail: the agent's summary, or the preview of a direct message.
export function hostQuestionsWaitingEmail(
  ctx: HostQuestionsWaitingContext,
  webAppUrl: string,
  now: Date = new Date(),
): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard/inbox`;
  const lines = ctx.questions
    .slice(0, WAITING_QUESTIONS_MAX)
    .map(({ question, unitName, createdAt, conversationId, guestMessage }) => ({
      text: `${unitName ?? "Deleted unit"}, ${waitingText(createdAt, now)}: ${messagePreview(guestMessage) ?? question}`,
      link: `${link}/${conversationId}`,
    }));
  return {
    to: ctx.recipients,
    subject:
      ctx.guestCount === 1
        ? "A guest is waiting for your answer"
        : `${ctx.guestCount} guests are waiting for your answer`,
    text: `${lines.map(({ text }) => text).join("\n")}\n\nAnswer in your Inbox: ${link}\n`,
    html: htmlPage(lines, link, "Answer in your Inbox"),
  };
}

// Titles and properties only: an entry's body can hold door codes.
export function hostKbReviewEmail(ctx: HostKbReviewContext, webAppUrl: string): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard/kb`;
  const intro =
    "Nobody has confirmed these knowledge base entries for a while. The assistant still answers guests from them, so please check that they are still true.";
  const lines = ctx.entries.map(({ title, propertyName }) => `${title}, ${propertyName}`);
  return {
    to: ctx.recipients,
    subject:
      ctx.dueCount === 1
        ? "1 knowledge base entry to review"
        : `${ctx.dueCount} knowledge base entries to review`,
    text: `${intro}\n\n${lines.join("\n")}\n\nReview your knowledge base: ${link}\n`,
    html: htmlPage([intro, ...lines], link, "Review your knowledge base"),
  };
}

// Never the message text: the guest reads it in the chat. The wording is true for an answer and for a
// message the host wrote without a question.
export function guestHostAnswerEmail(
  ctx: GuestAnswerContext & { recipient: string },
  webAppUrl: string,
): Email {
  const path = ctx.unitId ? `/stay/${ctx.unitId}` : `/chats/${ctx.conversationId}`;
  const link = `${baseUrl(webAppUrl)}${path}`;
  const where = ctx.unitName ? ` about ${ctx.unitName}` : "";
  const intro = `${ctx.hostName} sent you a message${where}.`;
  return {
    to: [ctx.recipient],
    subject: `${ctx.hostName} sent you a message`,
    text: `${intro}\n\nRead it in the chat: ${link}\n`,
    html: htmlPage([intro], link, "Open the chat"),
  };
}

// No guest data: counts only.
export function hostQuotaWarningEmail(ctx: HostQuotaContext, webAppUrl: string): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard`;
  const usage = `${ctx.tenantName} has used ${ctx.used} of ${ctx.included} AI replies included this month.`;
  const atLimit = "At the limit the assistant asks guests to wait for your personal reply.";
  const overage =
    ctx.overagePercent > 0
      ? `A ${ctx.overagePercent} percent overage keeps conversations going after that. ${atLimit}`
      : atLimit;
  return {
    to: ctx.recipients,
    subject: `${ctx.tenantName} has used 80 percent of its AI replies this month`,
    text: `${usage}\n\n${overage}\n\nSee your usage: ${link}\n`,
    html: htmlPage([usage, overage], link, "Open your dashboard"),
  };
}

const ICAL_SOURCE_LABELS: Record<string, string> = {
  airbnb: "Airbnb",
  booking: "Booking.com",
  vrbo: "VRBO",
  other: "external",
};

function utcMinute(iso: string): string {
  return new Date(iso).toISOString().slice(0, 16).replace("T", " ");
}

// The feed host, never the feed URL.
export function hostIcalFeedFailingEmail(
  ctx: HostIcalFeedFailingContext,
  webAppUrl: string,
  now: Date = new Date(),
): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard/units/${ctx.unitId}`;
  const label = ICAL_SOURCE_LABELS[ctx.source] ?? "external";
  const host = ctx.feedHost ? ` (${ctx.feedHost})` : "";
  // Degraded for 24 hours wins: a failed fetch on a degraded feed may follow a success minutes
  // ago, so "has not synced for 24 hours" would be false (record_ical_fetch_failure queues for
  // either reason).
  const degradedFor24h =
    ctx.degradedSince !== null && now.getTime() - Date.parse(ctx.degradedSince) >= DAY_MS;
  const degraded = ctx.degradedSince !== null && (ctx.consecutiveFailures === 0 || degradedFor24h);
  const since = utcMinute(degraded && ctx.degradedSince ? ctx.degradedSince : ctx.failingSince);
  const intro = degraded
    ? `Some events in the ${label} calendar${host} linked to ${ctx.unitName} could not be read since ${since} UTC. Guests are told the host will confirm dates until this is fixed.`
    : `The ${label} calendar${host} linked to ${ctx.unitName} has not synced since ${since} UTC. Its blocked dates stay as they were at the last successful sync.`;
  const error = `Last error: ${ctx.lastError ?? "unknown"}`;
  const next = "Check that the calendar link is still valid, or remove it and link it again.";
  return {
    to: ctx.recipients,
    subject: degraded
      ? `Some events in a calendar for ${ctx.unitName} could not be read for 24 hours`
      : `A calendar for ${ctx.unitName} has not synced for 24 hours`,
    text: `${intro}\n\n${error}\n\n${next}\n\nOpen the unit: ${link}\n`,
    html: htmlPage([intro, error, next], link, "Open the unit"),
  };
}

// "Tue, 5 Jan 2027": a calendar date of the property, formatted without shifting it.
const STAY_DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

function stayDate(isoDate: string): string {
  return STAY_DATE_FORMAT.format(new Date(`${isoDate}T00:00:00Z`));
}

function stayDay(isoDate: string, time: string | null): string {
  return time ? `${stayDate(isoDate)}, from ${time.slice(0, 5)}` : stayDate(isoDate);
}

function guestsText(count: number): string {
  return count === 1 ? "1 guest" : `${count} guests`;
}

// Ids, amounts and dates only: never a Stripe id.
export function guestBookingConfirmedEmail(
  ctx: BookingEmailContext & { guestEmail: string },
  webAppUrl: string,
): Email {
  const link = `${baseUrl(webAppUrl)}${ctx.bookingPath}`;
  const intro = `Your stay at ${ctx.unitName} with ${ctx.tenantName} is confirmed and paid.`;
  const checkIn = `Check-in: ${stayDay(ctx.startDate, ctx.checkInTime)}`;
  const checkOut = ctx.checkOutTime
    ? `Check-out: ${stayDate(ctx.endDate)}, by ${ctx.checkOutTime.slice(0, 5)}`
    : `Check-out: ${stayDate(ctx.endDate)}`;
  const guests = `Guests: ${guestsText(ctx.guestsCount)}`;
  const total = `Total paid: ${formatPrice(ctx.totalCents, ctx.currency)}`;
  const lines = [intro, checkIn, checkOut, guests, total];
  if (ctx.propertyAddress) {
    lines.push(`Address: ${ctx.propertyAddress}`);
  }
  return {
    to: [ctx.guestEmail],
    subject: `Your stay at ${ctx.unitName} is confirmed`,
    text: `${lines.join("\n")}\n\nSee your trip: ${link}\n`,
    html: htmlPage(lines, link, "See your trip"),
  };
}

export function hostNewBookingEmail(ctx: BookingEmailContext, webAppUrl: string): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard/bookings`;
  const start = stayDate(ctx.startDate);
  const end = stayDate(ctx.endDate);
  const who = ctx.guestName ? `${ctx.guestName} booked` : "A guest booked";
  const intro = `${who} ${ctx.unitName} and paid.`;
  const dates = `Dates: ${start} to ${end}`;
  const guests = `Guests: ${guestsText(ctx.guestsCount)}`;
  const total = `Total: ${formatPrice(ctx.totalCents, ctx.currency)}`;
  const lines = [intro, dates, guests, total];
  return {
    to: ctx.hostRecipients,
    subject: `New booking: ${ctx.unitName}, ${start} to ${end}`,
    text: `${lines.join("\n")}\n\nSee your bookings: ${link}\n`,
    html: htmlPage(lines, link, "Open your bookings"),
  };
}

// One sentence per refund reason; never a Stripe id.
function refundIntro(ctx: BookingRefundEmailContext): string {
  const stay = `${ctx.unitName}, ${stayDate(ctx.startDate)} to ${stayDate(ctx.endDate)}`;
  switch (ctx.reason) {
    case "nights_taken":
    case "blocked_date_overlap":
      return (
        `We could not keep your booking for ${stay}: the nights were taken while your payment ` +
        "was being confirmed."
      );
    case "payment_mismatch":
      return `We could not confirm your payment for ${stay}.`;
    case "booking_cancelled":
      return `Your booking for ${stay} was cancelled.`;
    case "check_in_passed":
      return `Your payment for ${stay} arrived after the check-in day.`;
    case "bookings_off":
      return `Your host can no longer take bookings for ${stay}.`;
    case "host_cancelled":
      return `Your host cancelled your stay at ${stay}.`;
    default:
      return `We could not keep your booking for ${stay}.`;
  }
}

export function guestBookingRefundedEmail(
  ctx: BookingRefundEmailContext & { guestEmail: string },
  webAppUrl: string,
): Email {
  const link = `${baseUrl(webAppUrl)}${ctx.stayPath}`;
  const intro = refundIntro(ctx);
  const refund =
    `Your payment of ${formatPrice(ctx.amountCents, ctx.currency)} has been refunded in full. ` +
    "It can take 5 to 10 days to show on your statement.";
  const lines = [intro, refund];
  return {
    to: [ctx.guestEmail],
    subject:
      ctx.reason === "host_cancelled"
        ? `Your refund for ${ctx.unitName} has been sent`
        : `Your booking for ${ctx.unitName} could not be kept`,
    text: `${lines.join("\n\n")}\n\nPick other dates: ${link}\n`,
    html: htmlPage(lines, link, "Pick other dates"),
  };
}

// No Stripe id: the host finishes setup on the payouts page.
export function hostPayoutBlockedEmail(ctx: HostPayoutBlockedContext, webAppUrl: string): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard/payouts`;
  const payouts = ctx.waitingCount === 1 ? "1 payout" : `${ctx.waitingCount} payouts`;
  const intro =
    ctx.waitingCount > 0
      ? `${ctx.tenantName} has ${payouts} waiting because Stripe setup is not finished.`
      : `${ctx.tenantName} has payouts waiting because Stripe setup is not finished.`;
  const next =
    "Finish your Stripe setup on the payouts page. Payouts are sent automatically once setup is done.";
  const lines = [intro, next];
  return {
    to: ctx.recipients,
    subject: "Finish your Stripe setup to receive payouts",
    text: `${lines.join("\n\n")}\n\nOpen payouts: ${link}\n`,
    html: htmlPage(lines, link, "Open payouts"),
  };
}

// No Stripe id: the payment is named by the unit and the stay only.
export function hostPaymentCheckStuckEmail(
  ctx: HostPaymentCheckStuckContext,
  webAppUrl: string,
): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard/bookings/${ctx.bookingId}`;
  const stay = `${ctx.unitName}, ${stayDate(ctx.startDate)} to ${stayDate(ctx.endDate)}`;
  const lines = [
    `We could not check the payment for ${stay} with Stripe after several tries.`,
    "Nothing was released or refunded automatically. We are looking into it.",
  ];
  return {
    to: ctx.recipients,
    subject: "A payment could not be checked",
    text: `${lines.join("\n\n")}\n\nOpen the booking: ${link}\n`,
    html: htmlPage(lines, link, "Open the booking"),
  };
}

// No Stripe id: the payment is named by the unit and the stay only.
export function hostRefundDisputedEmail(ctx: HostRefundDisputedContext, webAppUrl: string): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard/bookings/${ctx.bookingId}`;
  const stay = `${ctx.unitName}, ${stayDate(ctx.startDate)} to ${stayDate(ctx.endDate)}`;
  const lines = [
    `${stay}: This booking's payment is disputed in Stripe. Handle it in the Stripe dashboard.`,
  ];
  return {
    to: ctx.recipients,
    subject: "A booking's payment is disputed",
    text: `${lines.join("\n\n")}\n\nOpen the booking: ${link}\n`,
    html: htmlPage(lines, link, "Open the booking"),
  };
}

const CONFLICT_SOURCE_LABELS: Record<string, string> = {
  airbnb: "Airbnb",
  booking: "Booking.com",
  vrbo: "VRBO",
  other: "Another calendar",
};

// One line per conflict kind; never a feed URL, a UID or a Stripe id.
function conflictIntro(ctx: BookingConflictEmailContext): string {
  const { booking } = ctx;
  const guest = booking.guestName ?? "a guest";
  const guestPossessive = booking.guestName ? `${booking.guestName}'s` : "a guest's";
  const stay = `${stayDate(booking.startDate)} to ${stayDate(booking.endDate)}`;
  if (ctx.blockStart && ctx.blockEnd) {
    const source = CONFLICT_SOURCE_LABELS[ctx.source ?? "other"] ?? "Another calendar";
    const block = `${stayDate(ctx.blockStart)} to ${stayDate(ctx.blockEnd)}`;
    return (
      `Possible double booking: ${source} now shows ${block} on ${booking.unitName}, which ` +
      `overlaps a booking made here by ${guest} for ${stay}. Open the booking to resolve it.`
    );
  }
  switch (ctx.reason) {
    case "payment_mismatch":
      return (
        `A payment for ${guestPossessive} booking at ${booking.unitName}, ${stay} did not match ` +
        "the booking. It is being refunded in full."
      );
    case "booking_cancelled":
      return (
        `${booking.guestName ?? "A guest"} paid for ${booking.unitName}, ${stay} after the ` +
        "booking was cancelled. The payment is being refunded in full."
      );
    case "blocked_date_overlap":
      if (ctx.lateHold) {
        return (
          `Possible double booking: ${guest} paid for ${stay} on ${booking.unitName} after the ` +
          "hold ran out, and another calendar now blocks some of these nights. Open the booking " +
          "to resolve it."
        );
      }
      return (
        `${booking.guestName ?? "A guest"} paid for ${booking.unitName}, ${stay} after the hold ` +
        "ended and the nights were no longer free. The payment is being refunded in full."
      );
    case "nights_taken":
      return (
        `${booking.guestName ?? "A guest"} paid for ${booking.unitName}, ${stay} after the hold ` +
        "ended and the nights were no longer free. The payment is being refunded in full."
      );
    case "check_in_passed":
      return (
        `${booking.guestName ?? "A guest"} paid for ${booking.unitName}, ${stay} after the ` +
        "check-in day had passed. The payment is being refunded in full."
      );
    case "bookings_off":
      return (
        `${booking.guestName ?? "A guest"} paid for ${booking.unitName}, ${stay} after the hold ` +
        "ended, while your account could not take bookings. The payment is being refunded in full."
      );
    default:
      return `There is a problem with ${guestPossessive} booking at ${booking.unitName}, ${stay}.`;
  }
}

export function hostBookingConflictEmail(
  ctx: BookingConflictEmailContext,
  webAppUrl: string,
): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard/bookings/${ctx.bookingId}`;
  const intro = conflictIntro(ctx);
  const possibleDouble = Boolean(ctx.blockStart) || ctx.lateHold;
  return {
    to: ctx.booking.hostRecipients,
    subject: possibleDouble
      ? `Possible double booking at ${ctx.booking.unitName}`
      : `A payment for ${ctx.booking.unitName} is being refunded`,
    text: `${intro}\n\nOpen the booking: ${link}\n`,
    html: htmlPage([intro], link, "Open the booking"),
  };
}

// The host cancelled a paid booking (cancel_booking_by_host); sent at cancel time, before the refund
// is recorded, so it never says the money has arrived.
export function guestBookingCancelledEmail(
  ctx: BookingRefundEmailContext & { guestEmail: string },
  webAppUrl: string,
): Email {
  const link = `${baseUrl(webAppUrl)}${ctx.stayPath}`;
  const intro =
    `Your host had to cancel your stay at ${ctx.unitName}, ${stayDate(ctx.startDate)} to ` +
    `${stayDate(ctx.endDate)}. Your refund of ${formatPrice(ctx.amountCents, ctx.currency)} ` +
    "is on its way.";
  const timing = "It can take 5 to 10 days to show on your statement.";
  const lines = [intro, timing];
  return {
    to: [ctx.guestEmail],
    subject: `Your stay at ${ctx.unitName} was cancelled`,
    text: `${lines.join("\n\n")}\n\nPick other dates: ${link}\n`,
    html: htmlPage(lines, link, "Pick other dates"),
  };
}
