import {
  buildBusyMonths,
  CALENDAR_UNCONFIRMED_TEXT,
  formatCalendarUpdated,
} from "@/lib/busy-calendar";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Six months of busy days under the chat, from the public calendar functions only.
export function BusyCalendar({
  today,
  busyDays,
  syncedAt,
  unconfirmed,
}: {
  today: string;
  busyDays: string[];
  syncedAt: string | null;
  unconfirmed: boolean;
}) {
  const months = buildBusyMonths(today, busyDays);
  return (
    <section>
      <h2>Availability</h2>
      <p>Busy days are taken.</p>
      {unconfirmed ? <p>{CALENDAR_UNCONFIRMED_TEXT}</p> : null}
      {syncedAt ? <p>{`Calendar last updated ${formatCalendarUpdated(syncedAt)}`}</p> : null}
      {months.map((month) => (
        <table key={month.label}>
          <caption>{month.label}</caption>
          <thead>
            <tr>
              {WEEKDAYS.map((weekday) => (
                <th key={weekday} scope="col">
                  {weekday}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {month.weeks.map((week) => (
              <tr key={week.find((cell) => cell !== null)?.date}>
                {week.map((cell, index) =>
                  cell === null ? (
                    <td key={`blank-${index}`} />
                  ) : (
                    <td
                      key={cell.date}
                      data-busy={cell.busy ? "true" : undefined}
                      data-past={cell.past ? "true" : undefined}
                      aria-label={cell.busy ? `${cell.date} busy` : cell.date}
                    >
                      {cell.busy ? <s>{cell.day}</s> : cell.day}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </section>
  );
}
