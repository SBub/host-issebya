import { type PricePeriodRow, periodDatesText, pricePeriodFormValues } from "@/lib/price-periods";
import { formatPrice } from "@/lib/unit-display";
import {
  addPricePeriodAction,
  removePricePeriodAction,
  updatePricePeriodAction,
} from "@/app/dashboard/units/[unitId]/prices/actions";
import { PricePeriodForm } from "@/app/dashboard/units/[unitId]/prices/price-period-form";

// The unit's seasonal prices: a night inside a period uses its price, every other night the unit's
// nightly price. Overlapping periods are refused by the database.
export function SeasonalPricesSection({
  unitId,
  currency,
  periods,
}: {
  unitId: string;
  currency: string;
  periods: PricePeriodRow[];
}) {
  return (
    <section aria-labelledby="seasonal-prices-heading">
      <h2 id="seasonal-prices-heading">Seasonal prices</h2>
      <p>
        A night inside a seasonal price uses that price; every other night uses the unit&apos;s
        nightly price. Two seasonal prices of one unit cannot overlap.
      </p>
      <PricePeriodForm
        action={addPricePeriodAction.bind(null, unitId)}
        submitLabel="Add seasonal price"
      />
      {periods.length === 0 ? (
        <p>No seasonal prices yet.</p>
      ) : (
        <ul>
          {periods.map((period) => (
            <li key={period.id}>
              <p>
                <strong>{period.name}</strong>: {periodDatesText(period)},{" "}
                {formatPrice(period.nightly_price_cents, currency)} per night
              </p>
              <details>
                <summary>Edit</summary>
                <PricePeriodForm
                  action={updatePricePeriodAction.bind(null, unitId, period.id)}
                  initial={pricePeriodFormValues(period)}
                  initialUpdatedAt={period.updated_at}
                  submitLabel="Save seasonal price"
                />
              </details>
              <form action={removePricePeriodAction.bind(null, unitId, period.id)}>
                <button type="submit">Delete</button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
