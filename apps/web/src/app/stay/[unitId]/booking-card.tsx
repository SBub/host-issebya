"use client";

import { Button, Card, Flex, Grid, Text, TextField } from "@radix-ui/themes";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { bookingCardHref, nextDay } from "@/lib/stay-listing";
import { FormSelect } from "@/app/dashboard/form-select";

// The stay page's entry to /book/<unitId>: dates and guests only. The booking page checks the
// stay and prices it; this card computes no total. Without JS the GET form builds the same URL.
export function BookingCard({
  unitId,
  today,
  maxGuests,
  priceText,
}: {
  unitId: string;
  today: string;
  maxGuests: number;
  priceText: string;
}) {
  const router = useRouter();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [guests, setGuests] = useState("1");
  const guestOptions = Array.from({ length: maxGuests }, (_, index) => ({
    value: String(index + 1),
    label: String(index + 1),
  }));

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const href = bookingCardHref({
      unitId,
      from,
      to,
      guests: Number(guests),
      today,
      maxGuests,
    });
    if (href) {
      router.push(href);
    }
  }

  return (
    <Card size="3">
      <Flex direction="column" gap="4">
        <Text size="5" weight="bold">
          {priceText}
        </Text>
        <form method="get" action={`/book/${unitId}`} onSubmit={onSubmit}>
          <Flex direction="column" gap="3">
            <Grid columns="2" gap="3">
              <Text as="label" size="2" weight="medium">
                <Flex direction="column" gap="1">
                  Check-in
                  <TextField.Root
                    type="date"
                    name="from"
                    required
                    min={today}
                    value={from}
                    onChange={(event) => {
                      const value = event.target.value;
                      setFrom(value);
                      if (to && value && to <= value) {
                        setTo("");
                      }
                    }}
                  />
                </Flex>
              </Text>
              <Text as="label" size="2" weight="medium">
                <Flex direction="column" gap="1">
                  Checkout
                  <TextField.Root
                    type="date"
                    name="to"
                    required
                    min={from ? nextDay(from) : nextDay(today)}
                    value={to}
                    onChange={(event) => setTo(event.target.value)}
                  />
                </Flex>
              </Text>
            </Grid>
            <FormSelect
              label="Guests"
              name="guests"
              options={guestOptions}
              value={guests}
              onValueChange={setGuests}
            />
            <Button type="submit" size="3" style={{ width: "100%" }}>
              Check availability
            </Button>
          </Flex>
        </form>
      </Flex>
    </Card>
  );
}
