import { Box, Button, Dialog, Flex, Grid, ScrollArea } from "@radix-ui/themes";
import Image from "next/image";
import {
  type PhotoGridLayout,
  type PublicPhoto,
  gridPhotos,
  photoGridLayout,
  showAllPhotosButton,
} from "@/lib/unit-photos";

const CELLS = ["a", "b", "c", "d", "e"] as const;

// From sm up: the grid areas by layout. On a phone only the cover shows.
const LAYOUTS: Record<Exclude<PhotoGridLayout, "none">, { columns: string; areas: string }> = {
  single: { columns: "1fr", areas: '"a"' },
  pair: { columns: "1fr 1fr", areas: '"a b"' },
  trio: { columns: "2fr 1fr", areas: '"a b" "a c"' },
  quad: { columns: "2fr 1fr 1fr", areas: '"a b c" "a d d"' },
  full: { columns: "2fr 1fr 1fr", areas: '"a b c" "a d e"' },
};

const ROWS: Record<Exclude<PhotoGridLayout, "none">, string> = {
  single: "1fr",
  pair: "1fr",
  trio: "1fr 1fr",
  quad: "1fr 1fr",
  full: "1fr 1fr",
};

// The stay page listing photos (issue #256), in Airbnb's proportions: a wide, short frame whose
// tiles adapt to the photo count (one whole photo on a blurred copy; two side by side; the cover
// big with two, three or four beside it), rounded corners, and every photo in a dialog.
export function PhotoGrid({ photos }: { photos: PublicPhoto[] }) {
  const layout = photoGridLayout(photos.length);
  if (layout === "none") {
    return null;
  }
  const { columns, areas } = LAYOUTS[layout];
  const shown = gridPhotos(photos);

  return (
    <Box asChild position="relative" mb="6">
      <section aria-label="Photos">
        <Box style={{ borderRadius: "var(--radius-5)", overflow: "hidden" }}>
          <Grid
            gap="2"
            height={{ initial: "260px", sm: "300px", md: "340px" }}
            columns={{ initial: "1fr", sm: columns }}
            rows={{ initial: "1fr", sm: ROWS[layout] }}
            areas={{ initial: '"a"', sm: areas }}
          >
            {shown.map((photo, index) => (
              <Box
                key={photo.id}
                position="relative"
                overflow="hidden"
                gridArea={CELLS[index]}
                display={index === 0 ? "block" : { initial: "none", sm: "block" }}
              >
                {layout === "single" ? (
                  // One photo fills the whole frame: shown whole (contain) over a blurred copy of
                  // itself, so a tall photo is neither cropped to a strip nor blown up.
                  <>
                    <Image
                      src={photo.url}
                      alt=""
                      aria-hidden="true"
                      fill
                      unoptimized={photo.unoptimized}
                      sizes="100vw"
                      style={{ objectFit: "cover", filter: "blur(24px)", transform: "scale(1.1)" }}
                    />
                    <Image
                      src={photo.url}
                      alt={photo.alt}
                      fill
                      priority
                      unoptimized={photo.unoptimized}
                      sizes="(min-width: 1024px) 50vw, 100vw"
                      style={{ objectFit: "contain" }}
                    />
                  </>
                ) : (
                  <Image
                    src={photo.url}
                    alt={photo.alt}
                    fill
                    priority={index === 0}
                    unoptimized={photo.unoptimized}
                    sizes={index === 0 ? "(min-width: 1024px) 50vw, 100vw" : "25vw"}
                    style={{ objectFit: "cover" }}
                  />
                )}
              </Box>
            ))}
          </Grid>
        </Box>
        {showAllPhotosButton(photos.length) ? (
          <Box
            position={{ initial: "static", sm: "absolute" }}
            bottom="4"
            right="4"
            mt={{ initial: "3", sm: "0" }}
          >
            <Dialog.Root>
              <Dialog.Trigger>
                <Button variant="surface" color="gray" highContrast>
                  Show all photos
                </Button>
              </Dialog.Trigger>
              <Dialog.Content maxWidth="900px">
                <Dialog.Title>All photos</Dialog.Title>
                <ScrollArea type="auto" scrollbars="vertical" style={{ maxHeight: "70vh" }}>
                  <Flex direction="column" gap="3" pr="3">
                    {photos.map((photo) => (
                      <Image
                        key={photo.id}
                        src={photo.url}
                        alt={photo.alt}
                        width={1200}
                        height={800}
                        unoptimized={photo.unoptimized}
                        sizes="(min-width: 900px) 860px, 100vw"
                        style={{
                          width: "100%",
                          height: "auto",
                          borderRadius: "var(--radius-3)",
                        }}
                      />
                    ))}
                  </Flex>
                </ScrollArea>
                <Flex justify="end" mt="4">
                  <Dialog.Close>
                    <Button variant="soft" color="gray">
                      Close
                    </Button>
                  </Dialog.Close>
                </Flex>
              </Dialog.Content>
            </Dialog.Root>
          </Box>
        ) : null}
      </section>
    </Box>
  );
}
