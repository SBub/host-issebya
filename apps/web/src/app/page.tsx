import { Box, Flex, Grid, Link, Text } from "@radix-ui/themes";
import Image from "next/image";
import NextLink from "next/link";
import { PageHeader } from "@/app/page-header";
import { supabaseEnv } from "@/lib/env";
import { avatarLetter } from "@/lib/guest-chats";
import { privacyPath } from "@/lib/routes";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";
import { guestsText, nightlyPriceText, unitTypeLabel } from "@/lib/unit-display";
import { isLoopbackUrl, unitPhotoPublicUrl } from "@/lib/unit-photos";

type ListedUnit = {
  id: string;
  name: string;
  property_name: string;
  type: string;
  max_guests: number;
  nightly_price_cents: number;
  currency: string;
  has_seasonal_prices: boolean;
  cover_storage_path: string | null;
};

// The home page: every public listing as a card (cover photo, name, property, type and guests,
// price per night), each linking to its stay page. Anyone may see it.
export default async function HomePage() {
  const supabase = await createClient();
  const { data, error, status } = await supabase.rpc("list_public_units");
  if (error) {
    return failOnDbError({ status, error }, "Could not load the listings");
  }
  const units = (data ?? []) as ListedUnit[];
  const supabaseUrl = units.some((unit) => unit.cover_storage_path) ? supabaseEnv().url : "";

  return (
    <main>
      <PageHeader
        title="Places to stay"
        description="Ask the host's assistant anything, any time."
      />
      {units.length === 0 ? (
        <Text as="p" color="gray">
          No places yet.
        </Text>
      ) : (
        <Grid columns={{ initial: "1", xs: "2", md: "3" }} gap="5">
          {units.map((unit) => {
            const cover = unit.cover_storage_path
              ? unitPhotoPublicUrl(supabaseUrl, unit.cover_storage_path)
              : null;
            return (
              <Link asChild underline="none" highContrast key={unit.id}>
                <NextLink href={`/stay/${unit.id}`}>
                  <Flex direction="column" gap="3">
                    <Box
                      position="relative"
                      style={{
                        aspectRatio: "20 / 19",
                        borderRadius: "var(--radius-4)",
                        overflow: "hidden",
                        background: "var(--gray-a3)",
                      }}
                    >
                      {cover ? (
                        <Image
                          src={cover}
                          alt={unit.name}
                          fill
                          unoptimized={isLoopbackUrl(cover)}
                          sizes="(min-width: 1024px) 33vw, (min-width: 520px) 50vw, 100vw"
                          style={{ objectFit: "cover" }}
                        />
                      ) : (
                        <Flex align="center" justify="center" height="100%">
                          <Text size="9" weight="bold" color="gray">
                            {avatarLetter(unit.name)}
                          </Text>
                        </Flex>
                      )}
                    </Box>
                    <Flex direction="column" gap="1">
                      <Text weight="bold" size="3" truncate>
                        {unit.name}
                      </Text>
                      <Text color="gray" size="2" truncate>
                        {`${unit.property_name} · ${unitTypeLabel(unit.type)}, ${guestsText(unit.max_guests)}`}
                      </Text>
                      <Text size="2">
                        <Text weight="bold">{nightlyPriceText(unit)}</Text>
                        {" per night"}
                      </Text>
                    </Flex>
                  </Flex>
                </NextLink>
              </Link>
            );
          })}
        </Grid>
      )}
      <Box mt="7">
        <Link asChild size="1" color="gray">
          <NextLink href={privacyPath}>Privacy</NextLink>
        </Link>
      </Box>
    </main>
  );
}
