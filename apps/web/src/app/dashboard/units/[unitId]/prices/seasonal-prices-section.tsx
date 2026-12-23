import { Box, Button, Card, Flex, Heading, Strong, Text } from "@radix-ui/themes";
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
  feeBps,
}: {
  unitId: string;
  currency: string;
  periods: PricePeriodRow[];
  feeBps: number;
}) {
  return (
    <Card size="3" mt="5" asChild>
      <section aria-labelledby="seasonal-prices-heading">
        <Heading as="h2" id="seasonal-prices-heading" size="5" mb="2">
          Seasonal prices
        </Heading>
        <Text as="p" size="2" color="gray" mb="3">
          A night inside a seasonal price uses that price; every other night uses the unit&apos;s
          nightly price. Two seasonal prices of one unit cannot overlap.
        </Text>
        <PricePeriodForm
          action={addPricePeriodAction.bind(null, unitId)}
          submitLabel="Add seasonal price"
          currency={currency}
          feeBps={feeBps}
        />
        <Box mt="4">
          {periods.length === 0 ? (
            <Text as="p" color="gray" size="2">
              No seasonal prices yet.
            </Text>
          ) : (
            <Flex asChild direction="column" gap="3" p="0" m="0">
              <ul>
                {periods.map((period) => (
                  <li key={period.id}>
                    <Card variant="surface">
                      <Text as="p">
                        <Strong>{period.name}</Strong>: {periodDatesText(period)},{" "}
                        {formatPrice(period.nightly_price_cents, currency)} per night
                      </Text>
                      <Box my="2">
                        <details>
                          <summary>
                            <Text size="2">Edit</Text>
                          </summary>
                          <Box mt="2">
                            <PricePeriodForm
                              action={updatePricePeriodAction.bind(null, unitId, period.id)}
                              initial={pricePeriodFormValues(period)}
                              initialUpdatedAt={period.updated_at}
                              submitLabel="Save seasonal price"
                              currency={currency}
                              feeBps={feeBps}
                            />
                          </Box>
                        </details>
                      </Box>
                      <form action={removePricePeriodAction.bind(null, unitId, period.id)}>
                        <Button type="submit" size="1" variant="soft" color="red">
                          Delete
                        </Button>
                      </form>
                    </Card>
                  </li>
                ))}
              </ul>
            </Flex>
          )}
        </Box>
      </section>
    </Card>
  );
}
