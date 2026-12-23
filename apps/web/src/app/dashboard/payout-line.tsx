import { Text } from "@radix-ui/themes";
import { payoutLineText } from "@/lib/platform-fee";

// What guests see and what the host receives for the typed price; nothing while it is invalid.
export function PayoutLine({
  id,
  price,
  currency,
  feeBps,
}: {
  id: string;
  price: string;
  currency: string;
  feeBps: number;
}) {
  const text = payoutLineText(price, currency, feeBps);
  return text === null ? null : (
    <Text as="p" id={id} size="1" color="gray">
      {text}
    </Text>
  );
}
