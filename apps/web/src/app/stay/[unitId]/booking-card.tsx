"use client";

import { Button, Card, Flex, Text } from "@radix-ui/themes";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { capture } from "@/lib/analytics";
import type { CalendarMonth } from "@/lib/busy-calendar";
import { nightsBetween } from "@/lib/date-range";
import { bookingCardHref } from "@/lib/stay-listing";
import { FormSelect } from "@/app/dashboard/form-select";
import { DateRangePicker } from "@/app/stay/[unitId]/date-range-picker";

// The stay page's entry to /book/<unitId>: dates and guests only. The booking page checks the
// stay and prices it; this card computes no total. Without JS the GET form builds the same URL.
export function BookingCard({
  unitId,
  today,
  maxGuests,
  priceText,
  months,
  busyDays,
}: {
  unitId: string;
  today: string;
  maxGuests: number;
  priceText: string;
  months: CalendarMonth[];
  busyDays: string[];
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
            <DateRangePicker
              months={months}
              busyDays={busyDays}
              range={{ from, to }}
              onChange={(range) => {
                setFrom(range.from);
                setTo(range.to);
                if (range.from && range.to && (range.from !== from || range.to !== to)) {
                  capture("dates_selected", {
                    unit_id: unitId,
                    nights: nightsBetween(range.from, range.to),
                  });
                }
              }}
            />
            <input type="hidden" name="from" value={from} />
            <input type="hidden" name="to" value={to} />
            <FormSelect
              label="Guests"
              name="guests"
              options={guestOptions}
              value={guests}
              onValueChange={setGuests}
            />
            <Button type="submit" size="3" disabled={!from || !to} style={{ width: "100%" }}>
              Check availability
            </Button>
          </Flex>
        </form>
      </Flex>
    </Card>
  );
}
