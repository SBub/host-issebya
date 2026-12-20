import { Card, Heading, Table, Text } from "@radix-ui/themes";
import { formatSentDate } from "@/lib/booking-lists";
import { formatStayDate } from "@/lib/bookings";
import type { RecentTransferRow } from "@/lib/payout-transfers";
import { formatPrice } from "@/lib/unit-display";

// The owner's last transfers (issue #165), newest first. Server-renderable, no client state.
export function RecentTransfers({ rows }: { rows: RecentTransferRow[] }) {
  return (
    <Card size="3" mt="5" asChild>
      <section aria-labelledby="recent-payouts">
        <Heading as="h2" id="recent-payouts" size="4" mb="1">
          Recent payouts
        </Heading>
        <Text as="p" size="2" color="gray" mb="3">
          Stripe sends the money to your bank on its own schedule.
        </Text>
        {rows.length === 0 ? (
          <Text as="p" size="2" color="gray">
            No payouts yet.
          </Text>
        ) : (
          <Table.Root variant="surface">
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeaderCell scope="col">Booking</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell scope="col">Amount</Table.ColumnHeaderCell>
                <Table.ColumnHeaderCell scope="col">Sent</Table.ColumnHeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {rows.map((row) => (
                <Table.Row key={row.booking_id}>
                  <Table.Cell>
                    {row.unit_name}, {formatStayDate(row.start_date)} to{" "}
                    {formatStayDate(row.end_date)}
                  </Table.Cell>
                  <Table.Cell>{formatPrice(row.transfer_amount_cents, row.currency)}</Table.Cell>
                  <Table.Cell>{formatSentDate(row.transferred_at)}</Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        )}
      </section>
    </Card>
  );
}
