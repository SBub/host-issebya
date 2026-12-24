// The guest content CHECK on public.message (1 to 4000 characters). Kept apart from
// guest-messages.ts, which is server-only (it signs the user out on auth errors through
// next/headers), so the client chat thread can import it.
export const GUEST_MESSAGE_MAX_LENGTH = 4000;
