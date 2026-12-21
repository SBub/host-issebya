import { Button, Dialog, Flex, Grid, Heading, Text } from "@radix-ui/themes";
import { amenityPreview } from "@/lib/stay-listing";
import { AmenityIcon } from "@/app/stay/[unitId]/amenity-icon";

function AmenityList({ amenities, wide }: { amenities: string[]; wide: boolean }) {
  return (
    <Grid
      asChild
      columns={wide ? { initial: "1", xs: "2" } : "1"}
      gap="3"
      p="0"
      m="0"
      style={{ listStyle: "none" }}
    >
      <ul>
        {amenities.map((amenity) => (
          <Flex asChild key={amenity} align="center" gap="3">
            <li>
              <AmenityIcon label={amenity} />
              <Text>{amenity}</Text>
            </li>
          </Flex>
        ))}
      </ul>
    </Grid>
  );
}

// "What this place offers": the first 10 amenities with icons, all of them in a dialog.
export function AmenitiesSection({ amenities }: { amenities: string[] }) {
  if (amenities.length === 0) {
    return null;
  }
  const { shown, total, hasMore } = amenityPreview(amenities);
  return (
    <section>
      <Heading as="h2" size="5" mb="3">
        What this place offers
      </Heading>
      <AmenityList amenities={shown} wide />
      {hasMore ? (
        <Dialog.Root>
          <Dialog.Trigger>
            <Button variant="outline" mt="4">{`Show all ${total} amenities`}</Button>
          </Dialog.Trigger>
          <Dialog.Content maxWidth="480px">
            <Dialog.Title>What this place offers</Dialog.Title>
            <AmenityList amenities={amenities} wide={false} />
            <Flex justify="end" mt="4">
              <Dialog.Close>
                <Button variant="soft" color="gray">
                  Close
                </Button>
              </Dialog.Close>
            </Flex>
          </Dialog.Content>
        </Dialog.Root>
      ) : null}
    </section>
  );
}
