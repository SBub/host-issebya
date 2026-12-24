import type { ReactNode } from "react";

// The hosting links (Dashboard, Inbox, Bookings) and the profile menu (Payouts, Plan) live in the
// top bar now (app/header-nav.tsx). Pages keep their own login and membership redirects.
export default function DashboardLayout({ children }: { children: ReactNode }) {
  return children;
}
