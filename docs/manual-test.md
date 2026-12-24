# Manual test guide (about 2 hours)

This guide checks every main feature end to end in the running app: the AI chat, the handover to
the host, tenant isolation, calendar sync, availability and prices, booking and payment, a
repeated payment event, and a cancel with refund.

Each step says who you are, where you click, what you should see, and what it proves. If a step
fails, write down the step number and what you saw, then go on with the next step if you can.

**It changes no hosted system.** Everything runs against the local Docker database and Stripe
**test mode**, which moves no real money. Every Stripe key must start with `sk_test_`. Never use a
live key (`sk_live_` or `pk_live_`), and never add `--live` to a `stripe` command.

## Step 0. Setup (about 15 minutes, plus 30 once for Stripe)

1. **Install and configure.** Follow "Run it locally" in the [README](../README.md): the signing
   key, `yarn supabase start`, and both `.env.development` files.
2. **Start the app.** Make sure Docker Desktop is running. In the repo root run `yarn dev` and wait
   for the line `web: http://localhost:3011`. If it stops with `yarn dev preflight failed:`, do
   what the `fix:` line says and run `yarn dev` again.
3. **Open these tabs:**
   - the app: http://localhost:3011
   - Mailpit (all emails and login codes): http://localhost:54534
   - the Inngest UI (background jobs): http://localhost:8288
   - Studio (the database): http://localhost:54533, then **SQL Editor**
4. **Three browser windows, one login each.** To log in, open http://localhost:3011/login, type
   the email, press **Send code**, find the 6-digit code in Mailpit, paste it and submit.

   | Window                   | Account             | Role                                   |
   | ------------------------ | ------------------- | -------------------------------------- |
   | Chrome, normal window    | `guest@test.local`  | the guest                              |
   | Chrome, incognito window | `host@test.local`   | owner of "Demo Host"                   |
   | Safari or Firefox        | `host-b@test.local` | owner of "Second Host", another tenant |

   If `host@test.local` has no "Demo Host" on its dashboard, the seed data is missing: run
   `yarn supabase db reset` (this wipes the local database) and log in again.

5. **Is Stripe ready?** In the Studio SQL Editor run:

   ```sql
   select private.tenant_can_take_bookings('5eed0000-0000-4000-8000-000000000001');
   ```

   If it says `true`, skip to Step 1. If it says `false`, Demo Host has no Stripe payout account
   yet. Do Step 0b below once (about 30 minutes). Steps 1 to 5 work without Stripe, so you can
   also do them first.

**If login codes arrive but the app's own emails do not:** run `nc -z 127.0.0.1 54535`. If it
does not say "succeeded", run `yarn supabase stop`, then `yarn supabase start` (your data is
kept), then `yarn dev` again.

## Step 0b. Connect Stripe for Demo Host (once, about 30 minutes)

Stripe test mode is free. Never paste a key into a chat, an issue or a commit.

1. **Stripe CLI.** In a terminal run `stripe --version`. If it prints a version, go on. If not,
   install it (on macOS: `brew install stripe/stripe-cli/stripe`), then check again.
2. **Test mode.** Open the Stripe Dashboard and log in. Switch on **Test mode** with the toggle at
   the top right (in newer dashboards it is called a "Sandbox"). Every page now shows a test mode
   banner. Stay in test mode for everything below.
3. **Connect.** In the left menu open **Connect** (or search "Connect"). Click **Get started**,
   choose the platform or marketplace option with **Express** accounts, and finish the short
   setup form. Expected: Connect shows an empty **Connected accounts** list.
4. **The secret key.** Open **Developers**, then **API keys**, and reveal the **Secret key**. It
   must start with `sk_test_`. Copy it.
5. **Put the key into both apps.** In the repo root:
   - In `apps/web/.env.development` set `STRIPE_SECRET_KEY=` followed by that key, and check that
     the file has `WEB_APP_URL=http://localhost:3011`.
   - In `apps/guest-communication-agent/.env.development` set `STRIPE_SECRET_KEY=` followed by the
     same key.
   - Check that no Stripe variable name starts with `NEXT_PUBLIC_` (those are sent to every
     browser).
6. **CLI login.** In a terminal run `stripe login`. A browser tab opens. Check that the pairing
   code matches the one in the terminal, and click **Allow access**. Expected in the terminal: a
   "Done!" line.
7. **Forward Stripe events to your machine.** In a new terminal run
   `stripe listen --forward-to localhost:3011/api/stripe/webhook --forward-connect-to localhost:3011/api/stripe/connect-webhook`.
   Expected: "Ready! ... Your webhook signing secret is ..." followed by a secret that starts with
   `whsec_`. Put that value into both `STRIPE_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET`
   in `apps/web/.env.development`. **Leave this terminal open for the whole test.** This guide
   calls it the Stripe terminal.
8. **Restart the app.** In the `yarn dev` terminal press Ctrl+C, run `yarn dev` again and wait for
   `web: http://localhost:3011`.
9. **Start the payout setup.** As `host@test.local` in Chrome incognito, open
   http://localhost:3011/dashboard/payouts. Expected: "Not set up", a select "Country of your bank
   account" and a **Set up payouts** button. Choose **Germany** and click **Set up payouts**.
   Expected: "Opening Stripe...", then Stripe's onboarding page.
   - If it says "Could not finish, try again", look in the `yarn dev` terminal for
     `[connect] could not start the onboarding` and note the error.
10. **Fill in Stripe's test data.** Wherever Stripe offers a button to use test data, a test phone
    number or a test bank account, click it. Otherwise use Stripe's public test values:
    - SMS code: `000000`
    - Business type: Individual, any name
    - Date of birth: 01/01/1901
    - Address line 1: `address_full_match`, city Berlin, postal code 10115
    - IBAN: `DE89370400440532013000`
    - If an ID document is asked for, choose Stripe's test document option.
11. **Submit.** Expected: Stripe sends you back to a page that says "Checking with Stripe", and
    after 5 seconds you are on the Payouts page. Within a minute (reload if needed) it says
    **"Ready to receive payouts"**. In the Stripe terminal you see `account.updated` lines, each
    followed by `[200]`.
    - If it says "Stripe needs more information: ...", wait 30 seconds and reload. If it is still
      not ready, the text after the colon says what Stripe wants: click **Continue setup** and
      finish it.
12. **Check.** In the Studio SQL Editor run the query from item 5 of Step 0 again. Expected:
    `true`.

What it proves: a host connects a Stripe account for payouts through Stripe's own onboarding. The
app never sees bank details. The account is linked to the tenant only after the server checks
with Stripe that it really belongs to this host, and a double click creates one account, not two
(an idempotency key at Stripe and a UNIQUE column in the database).

---

## Step 1. The guest chats with the AI agent

- **Who and where:** `guest@test.local` in the Chrome normal window, on Sea View's page
  http://localhost:3011/stay/5eed0000-0000-4000-8000-000000000021. Click **Chat with us** if no
  chat is open.
- **Do:** send "What time is check-in, and can I smoke on the balcony?".
- **Expected:** "Typing..." for a few seconds, then one reply from "Assistant". It says check-in
  is from 15:00 and that smoking is not allowed. It does not invent other rules.
- **Also look:** in the Inngest UI, click **Runs**, then the newest `guest-reply` run. You see its
  steps one by one (`check`, `load`, one or more `model-call-<n>`, `availability-guard`,
  `save-reply`).
- **What it proves:** a guest of one host talks to that host's agent, which answers from the
  host's own facts. Each step of the agent is a durable step that can be retried on its own.

## Step 2. A question the agent cannot answer goes to the host

- **Who and where:** the guest in Chrome; the host in Chrome incognito.
- **Do, one by one:**
  1. As the guest, send "Is there a baby crib in the apartment?". If an earlier test already
     taught the agent the answer, send "Is there a pizza place that delivers to the apartment?"
     instead.
  2. Expected: the reply says the host has been asked and will reply here. It does not claim
     anything about the crib.
  3. As the host, open http://localhost:3011/dashboard/inbox. Expected: the
     conversation is first in the list with **Needs your answer**, and opens with the question
     highlighted and an answer form under it. Within about a minute, Mailpit shows one email to
     `host@test.local` about the new question.
  4. As the host, type "Yes, a foldable crib is in the bedroom closet." (or a pizza answer), leave
     **Save to knowledge base** ticked, and press **Send answer**. Expected: the form gives way to
     "No question is waiting. The assistant is handling this conversation."
  5. As the guest, without reloading: the answer appears within a second as "Demo Host (host):
     ...", with a yellow background, so it is clearly from a person, not the AI.
  6. As the guest, ask the same question again in other words ("Do you have a cot for a baby?").
     Expected: the agent now answers by itself from the saved answer.
- **What it proves:** the agent never stays silent and never invents an answer; it hands over to
  a person. Closing the question, saving the host's message and saving the knowledge base entry
  happen in one database transaction. The email goes through an outbox, so it is sent once, even
  if the email worker crashes.

## Step 3. Another host sees nothing

- **Who and where:** `host-b@test.local` in Safari or Firefox.
- **Do, one by one:**
  1. Open http://localhost:3011/dashboard/inbox. Expected: Demo Host's crib question is not there.
  2. Open http://localhost:3011/dashboard/units/5eed0000-0000-4000-8000-000000000021 (Demo Host's
     Sea View). Expected: a "not found" page, not the unit.
- **What it proves:** tenants are isolated by the database itself (row-level security), not only
  by the app's pages.

## Step 4. The host links an Airbnb calendar

- **Who and where:** `host@test.local` in Chrome incognito, on Sea View's dashboard page
  http://localhost:3011/dashboard/units/5eed0000-0000-4000-8000-000000000021.
- **Do, one by one:**
  1. Scroll to **Calendars**. In "From" choose Airbnb. In "Calendar link (iCal)" type
     `http://localhost:3011/dev/ical/airbnb-sample.ics` (a sample file the local app serves).
     Click **Link calendar**. Expected: "Calendar linked. The first sync runs within 15 minutes."
     If it says "This calendar is already linked.", an earlier test linked it; that is fine.
  2. Click **Sync now**. Wait about a minute and reload the page.
  3. Expected: "Last synced" shows a time a minute ago, "Last error: None", and four busy ranges,
     the first one "2027-01-04 to 2027-01-08 (checkout), Airbnb".
  4. As the guest, open Sea View's page
     http://localhost:3011/stay/5eed0000-0000-4000-8000-000000000021. Expected: under
     "Availability", January 2027 has days 4 to 7 struck through, and day 8 is not.
- **What it proves:** the app imports busy dates from Airbnb. A re-sync updates rows instead of
  adding copies (UNIQUE per calendar event). The check-out day stays free for the next guest,
  because a stay is a half-open range: 4 to 8 January means the nights of the 4th to the 7th.

## Step 5. The agent answers availability and price

- **Who and where:** the guest in Chrome, in Sea View's chat.
- **Do, one by one,** waiting for each reply:
  1. Send "Is the apartment free from 8 to 11 January 2027 for 2 guests, and how much in total?".
     Expected: the dates are available, 3 nights, a total of 360 EUR, and the host will confirm.
  2. Send "Can we stay from 6 to 9 January 2027 instead?". Expected: those dates are taken (they
     overlap the Airbnb booking), no price, and other dates are suggested.
- **If a reply is exactly "The host has been asked and will reply here.":** the safety check
  held the reply and handed it to the host. That is a safe outcome, not a broken app; note it.
- **Nothing waits in the host inbox here, by design.** A quote is only an answer, not a request.
  While bookings are off, the reply says the host will confirm; after Step 6 the same reply ends
  with a booking link instead. The inbox asks for an answer only for questions the agent cannot answer.
- **What it proves:** the price comes from the database in whole cents, never from the model. The
  agent checks the calendar with a tool, and the server checks the reply against the calendar
  before it is sent.

## Step 6. Turn bookings on

Bookings are behind two switches, so they can never open by accident: one in the app and one in
the database. Both are platform-wide (they turn bookings on for every host at once, on your local
machine only). A host can then take bookings only if their own Stripe payout account is ready
(Step 0b), so in this test that is Demo Host only.

- **Who and where:** a text editor, the `yarn dev` terminal, the Studio SQL Editor, the Stripe
  terminal.
- **Do, one by one:**
  1. Set `BOOKINGS_ENABLED=true` in `apps/web/.env.development` and in
     `apps/guest-communication-agent/.env.development`.
  2. Check that the Stripe terminal from Step 0b is still running `stripe listen`. If you closed
     it, run
     `stripe listen --forward-to localhost:3011/api/stripe/webhook --forward-connect-to localhost:3011/api/stripe/connect-webhook`
     again and compare the printed `whsec_` secret with `STRIPE_WEBHOOK_SECRET` and
     `STRIPE_CONNECT_WEBHOOK_SECRET` in `apps/web/.env.development`. If they differ, paste the new
     value into both. Leave this terminal open.
  3. In the `yarn dev` terminal press Ctrl+C and run `yarn dev` again.
  4. In the Studio SQL Editor run `update public.platform_setting set bookings_enabled = true;`.
- **What it proves:** the app flag shows the booking pages, and the database switch lets the
  database accept holds. The database refuses bookings on its own when its switch is off.

## Step 7. The guest books and pays

- **Who and where:** the guest in Chrome, the Stripe terminal.
- **Do, one by one:**
  1. Open
     http://localhost:3011/book/5eed0000-0000-4000-8000-000000000022?from=2027-02-21&to=2027-02-24&guests=2
     (Garden Apartment, 3 nights at 90 EUR). Expected: the price of each night, "Total €270.00",
     "Your dates are held for 36 minutes while you pay." and a button **Pay €270.00**.
  2. Click **Pay €270.00**. Expected: Stripe Checkout with a test mode badge.
  3. Pay with Stripe's test card `4242 4242 4242 4242`, expiry `12 / 34`, CVC `123`, any name.
  4. Expected: you come back to a trip page. It may say "Waiting for payment confirmation" for a
     few seconds, then shows "Confirmed" and "Total €270.00". Write the id from the address bar
     (after `/trips/`) down as `<B1>`.
  5. In the Stripe terminal, expected: `--> checkout.session.completed [evt_...]` followed by
     `<-- [200] POST http://localhost:3011/api/stripe/webhook`. Write the `evt_...` id down as
     `<EVT1>`.
  6. Within about a minute Mailpit shows two emails: "Your stay at Garden Apartment is confirmed"
     to the guest, and "New booking: Garden Apartment, Sun, 21 Feb 2027 to Wed, 24 Feb 2027" to
     the host.
  7. As the host, open http://localhost:3011/dashboard/bookings. Expected: the new stay is listed.
- **If a page says "You already have dates on hold. Finish paying or wait until they are
  released.":** an earlier test left holds (a guest may hold at most two stays at once). Use other
  dates in February 2027, or wait until the old holds expire (36 minutes after they were made) and
  the sweeper releases them.
- **What it proves:** the nights are held in the database before the guest pays, so two guests
  can never pay for the same nights (a database constraint refuses the second hold). A signed
  Stripe event confirms the booking exactly once.

## Step 8. A resent payment event changes nothing

- **Who and where:** a third terminal, the Stripe terminal, Mailpit, the Studio SQL Editor.
- **Do, one by one:**
  1. Run `stripe events resend <EVT1>`. Expected in the Stripe terminal: the same event again,
     answered `[200]`.
  2. In the Studio SQL Editor run:
     ```sql
     select status from public.booking where id = '<B1>';
     select count(*) from public.stripe_event where event_id = '<EVT1>';
     ```
     Expected: `confirmed`, and `1`.
  3. Wait one minute. Expected: no new email in Mailpit.
- **What it proves:** Stripe delivers events "at least once", so repeats happen in real life. The
  event id is UNIQUE in the database, so a repeat is recognised and applied zero more times, and
  the outbox's dedupe keys stop a second email.

## Step 9. The host cancels and the guest is refunded

- **Who and where:** `host@test.local` in Chrome incognito, Mailpit, a terminal.
- **Do, one by one:**
  1. Open http://localhost:3011/dashboard/bookings/<B1> and click **Cancel and refund Guest**.
     Expected: "Cancelled. Guest will get a full refund."
  2. Click the button again if it is still shown, or reload the page. Expected: Status
     "Cancelled", and no second refund is started.
  3. Within about a minute Mailpit shows two emails to the guest: "Your stay at Garden Apartment
     was cancelled" and then "Your refund for Garden Apartment has been sent". Neither contains a
     Stripe id (`pi_` or `re_`).
  4. In the Studio SQL Editor run
     `select stripe_payment_intent_id from public.payment where booking_id = '<B1>';` and write
     the result down as `<PI1>`. In a terminal run `stripe get /v1/refunds -d payment_intent=<PI1>`.
     Expected: exactly one refund of 27000 (cents).
- **What it proves:** the cancel is recorded in the database first, and the refund is a separate
  job with an idempotency key, so a retry or a double click never refunds twice. The guest hears
  about the cancel at once, and about the money when Stripe confirms it.

## Step 10. Clean up (2 minutes)

1. In the Studio SQL Editor run `update public.platform_setting set bookings_enabled = false;`.
2. Set `BOOKINGS_ENABLED=false` in both `.env.development` files.
3. Stop `stripe listen` (Ctrl+C) and `yarn dev` (Ctrl+C). `yarn supabase stop` stops the database.
