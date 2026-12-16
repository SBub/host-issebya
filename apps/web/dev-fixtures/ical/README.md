# iCal development fixtures

Sample calendars for trying the iCal import by hand. The web app serves them, only while it runs
in development (`yarn dev`), at `http://localhost:3011/dev/ical/<file>.ics`; in every other
environment that route answers 404. The agent's fetcher accepts `http://localhost` only when its
own `NODE_ENV` is `development`.

| file                 | shape                                                         |
| -------------------- | ------------------------------------------------------------- |
| `airbnb-sample.ics`  | Airbnb: all-day `Reserved` events and one `Not available` one |
| `booking-sample.ics` | Booking.com: `CLOSED - Not available` events                  |
| `empty.ics`          | a valid calendar without events                               |
| `broken.ics`         | not iCalendar at all (a login page)                           |

## Scenarios

1. On a unit page of the dashboard, link `http://localhost:3011/dev/ical/airbnb-sample.ics`
   (source Airbnb), then press **Sync now**. The blocked dates appear in the Calendars section.
2. New booking: add a `VEVENT` with a new `UID` to `airbnb-sample.ics`, press Sync now.
3. Cancellation: remove a `VEVENT`, press Sync now; its dates disappear.
4. Unchanged: press Sync now without editing; the route answers 304 to the stored `ETag`.
5. Suspicious empty feed: copy `empty.ics` over `airbnb-sample.ics` (keep a backup) and sync
   three times: the first two keep the dates ("The calendar came back empty; keeping the previous
   dates."), the third applies the empty calendar.
6. Broken feed: copy `broken.ics` over it and sync: "Last error" says the file could not be read,
   the dates stay, and the next try backs off (15 minutes, 30 minutes, 1 hour, up to 6 hours).

Keep the dates in the future (2027 and later) so they stay within the useful range.
