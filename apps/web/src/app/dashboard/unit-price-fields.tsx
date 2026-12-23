"use client";

import { Box, Button, Flex, Grid, Text, TextField } from "@radix-ui/themes";
import { useId, useRef, useState } from "react";
import { capture } from "@/lib/analytics";
import { payoutLineText, priceSuggestion } from "@/lib/platform-fee";
import { CURRENCIES, priceInputValue } from "@/lib/unit-display";
import { FormSelect } from "@/app/dashboard/form-select";
import { PayoutLine } from "@/app/dashboard/payout-line";

// The unit form's price and currency with the live payout line, and the "I want to receive"
// helper. Rendered inside the keyed form, so this state restarts from the new values after every
// response and every Reload. The receive amount has no name: it is never submitted.
export function UnitPriceFields({
  defaultPrice,
  defaultCurrency,
  feeBps,
}: {
  defaultPrice: string;
  defaultCurrency: string;
  feeBps: number;
}) {
  const [price, setPrice] = useState(defaultPrice);
  const [currency, setCurrency] = useState(defaultCurrency);
  const [receive, setReceive] = useState("");
  const previewCounted = useRef(false);
  const lineId = useId();
  const receiveHintId = useId();
  const hasLine = payoutLineText(price, currency, feeBps) !== null;
  const suggestion = priceSuggestion(receive, currency, feeBps);

  function changeReceive(value: string) {
    setReceive(value);
    // Counted once per mounted form, and never with the amount.
    if (!previewCounted.current && priceSuggestion(value, currency, feeBps) !== null) {
      previewCounted.current = true;
      capture("price_preview_used");
    }
  }

  return (
    <>
      <Grid columns={{ initial: "1", sm: "2" }} gap="3">
        <Flex direction="column" gap="1">
          <Text as="label" size="2" weight="medium">
            <Flex direction="column" gap="1">
              Nightly price
              <TextField.Root
                name="nightly_price"
                type="number"
                min={0}
                max={100000}
                step="0.01"
                required
                value={price}
                onChange={(event) => setPrice(event.target.value)}
                aria-describedby={hasLine ? lineId : undefined}
              />
            </Flex>
          </Text>
          <PayoutLine id={lineId} price={price} currency={currency} feeBps={feeBps} />
        </Flex>
        <FormSelect
          label="Currency"
          name="currency"
          defaultValue={defaultCurrency}
          onValueChange={setCurrency}
          options={CURRENCIES.map((option) => ({ value: option, label: option }))}
        />
      </Grid>
      <Flex direction="column" gap="1">
        <Text as="label" size="2" weight="medium">
          <Flex direction="column" gap="1">
            I want to receive (optional)
            <TextField.Root
              inputMode="decimal"
              autoComplete="off"
              value={receive}
              onChange={(event) => changeReceive(event.target.value)}
              onKeyDown={(event) => {
                // Enter here must not save the unit.
                if (event.key === "Enter") {
                  event.preventDefault();
                }
              }}
              aria-describedby={receiveHintId}
            />
          </Flex>
        </Text>
        <Text as="p" id={receiveHintId} size="1" color="gray">
          Per night, after the platform fee. It only suggests a price and is not saved.
        </Text>
        <Box role="status">
          {suggestion ? (
            <Text as="p" size="2">
              {suggestion.text}
            </Text>
          ) : null}
        </Box>
        {suggestion?.kind === "price" ? (
          <Box>
            <Button
              type="button"
              variant="soft"
              size="1"
              onClick={() => setPrice(priceInputValue(suggestion.priceCents))}
            >
              Use this price
            </Button>
          </Box>
        ) : null}
      </Flex>
    </>
  );
}
