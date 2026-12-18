import { formatPrice } from "@/tenant-agent/prompt";

export interface HostQuestionContext {
  recipients: string[];
  tenantName: string;
  question: string;
  unitName: string | null;
  questionStatus: string;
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
  amountCents: number;
  currency: string;
  stayPath: string;
}

export interface HostPayoutBlockedContext {
  recipients: string[];
  tenantName: string;
  // Whether the Stripe account can take transfers now: the worker skips a stale email.
  accountReady: boolean;
  waitingCount: number;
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

function htmlPage(paragraphs: string[], link: string, linkLabel: string): string {
  const body = paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join("\n");
  return `${body}\n<p><a href="${escapeHtml(link)}">${escapeHtml(linkLabel)}</a></p>`;
}

// Never the guest's message text: only the agent's summary of the question.
export function hostNewQuestionEmail(ctx: HostQuestionContext, webAppUrl: string): Email {
  const link = `${baseUrl(webAppUrl)}/dashboard/inbox`;
  const where = ctx.unitName ? ` about ${ctx.unitName}` : "";
  const intro = `A guest asked a question${where} that the assistant could not answer.`;
  const question = `Question: ${ctx.question}`;
  return {
    to: ctx.recipients,
    subject: `New guest question for ${ctx.tenantName}`,
    text: `${intro}\n\n${question}\n\nAnswer it in your inbox: ${link}\n`,
    html: htmlPage([intro, question], link, "Open your inbox"),
  };
}

// Never the answer text: the guest reads it in the chat.
export function guestHostAnswerEmail(
  ctx: GuestAnswerContext & { recipient: string },
  webAppUrl: string,
): Email {
  const path = ctx.unitId ? `/stay/${ctx.unitId}` : `/chats/${ctx.conversationId}`;
  const link = `${baseUrl(webAppUrl)}${path}`;
  const where = ctx.unitName ? ` about ${ctx.unitName}` : "";
  const intro = `${ctx.hostName} answered your question${where}.`;
  return {
    to: [ctx.recipient],
    subject: `${ctx.hostName} answered your question`,
    text: `${intro}\n\nRead the answer in the chat: ${link}\n`,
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

const DAY_MS = 86_400_000;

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

export function guestBookingRefundedEmail(
  ctx: BookingRefundEmailContext & { guestEmail: string },
  webAppUrl: string,
): Email {
  const link = `${baseUrl(webAppUrl)}${ctx.stayPath}`;
  const intro =
    `We could not keep your booking for ${ctx.unitName}, ${stayDate(ctx.startDate)} to ` +
    `${stayDate(ctx.endDate)}: the nights were taken while your payment was being confirmed.`;
  const refund =
    `Your payment of ${formatPrice(ctx.amountCents, ctx.currency)} has been refunded in full. ` +
    "It can take 5 to 10 days to show on your statement.";
  const lines = [intro, refund];
  return {
    to: [ctx.guestEmail],
    subject: `Your booking for ${ctx.unitName} could not be kept`,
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
