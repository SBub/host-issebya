-- No delete or truncate of a booking by the service role (issue #194). A booking delete cascades
-- to booking_event, and the append-only guard of booking_event lets cascade-fired deletes through,
-- so a booking delete would silently erase its event log. Only a tenant delete (offboarding, the
-- FK cascade, which runs with the table owner's rights) removes bookings and their events. If
-- offboarding ever needs more than the tenant delete, it gets a dedicated, documented security
-- definer function, never a table grant. The service role keeps select, insert and update.
revoke delete, truncate on table public.booking from service_role;
