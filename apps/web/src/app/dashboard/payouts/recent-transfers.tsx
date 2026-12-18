import { formatSentDate } from "@/lib/booking-lists";
import { formatStayDate } from "@/lib/bookings";
import type { RecentTransferRow } from "@/lib/payout-transfers";
import { formatPrice } from "@/lib/unit-display";

// The owner's last transfers (issue #165), newest first. Server-renderable, no client state.
export function RecentTransfers({ rows }: { rows: RecentTransferRow[] }) {
  return (
    <section aria-labelledby="recent-payouts">
      <h2 id="recent-payouts">Recent payouts</h2>
      <p>Stripe sends the money to your bank on its own schedule.</p>
      {rows.length === 0 ? (
        <p>No payouts yet.</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th scope="col">Booking</th>
                <th scope="col">Amount</th>
                <th scope="col">Sent</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.booking_id}>
                  <td>
                    {row.unit_name}, {formatStayDate(row.start_date)} to{" "}
                    {formatStayDate(row.end_date)}
                  </td>
                  <td>{formatPrice(row.transfer_amount_cents, row.currency)}</td>
                  <td>{formatSentDate(row.transferred_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
