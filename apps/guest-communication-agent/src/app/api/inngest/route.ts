import { serve } from "inngest/next";
import { stripeBillingEventFunction } from "@/billing/stripe-billing-event";
import { bookingRefundFunction } from "@/bookings/booking-refund";
import { bookingTransfersFunction } from "@/bookings/booking-transfers";
import { bookingHoldSweeperFunction } from "@/bookings/hold-sweeper";
import { stripeBookingEventFunction } from "@/bookings/stripe-booking-event";
import {
  stripeConnectAccountFunction,
  stripeConnectEventFunction,
} from "@/connect/stripe-connect-account";
import { icalFeedSyncFunction } from "@/ical/ical-feed-sync";
import { icalSchedulerFunction } from "@/ical/ical-scheduler";
import { inngest } from "@/lib/inngest";
import { onlineEvalSamplerFunction } from "@/online-evals/sampler";
import { onlineEvalScoreFunction } from "@/online-evals/score-reply";
import { kbReviewEmailFunction } from "@/outbox/kb-review-email";
import { outboxWorkerFunction } from "@/outbox/outbox-worker";
import { waitingQuestionsReminderFunction } from "@/outbox/waiting-questions-reminder";
import { embedKbEntryFunction } from "@/tenant-agent/embed-kb-entry";
import { guestReplyFunction } from "@/tenant-agent/guest-reply";
import { kbEmbeddingSweeperFunction } from "@/tenant-agent/kb-sweeper";
import { reservationSweeperFunction } from "@/tenant-agent/reservation-sweeper";
import { guestReplySweeperFunction } from "@/tenant-agent/sweeper";

// Inngest's discovery/execution endpoint: the Dev Server (local) and
// Inngest Cloud (prod) both call this to find and invoke registered
// functions. Must live at /api/inngest for auto-discovery to work (see the
// inngest-setup skill's "Common Gotcha").
export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    guestReplyFunction,
    guestReplySweeperFunction,
    reservationSweeperFunction,
    embedKbEntryFunction,
    kbEmbeddingSweeperFunction,
    outboxWorkerFunction,
    waitingQuestionsReminderFunction,
    kbReviewEmailFunction,
    stripeBillingEventFunction,
    stripeConnectAccountFunction,
    stripeConnectEventFunction,
    stripeBookingEventFunction,
    bookingHoldSweeperFunction,
    bookingRefundFunction,
    bookingTransfersFunction,
    onlineEvalSamplerFunction,
    onlineEvalScoreFunction,
    icalSchedulerFunction,
    icalFeedSyncFunction,
  ],
});
