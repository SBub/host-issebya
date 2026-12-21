import { Box, Card, Flex, Heading, Text } from "@radix-ui/themes";
import { supabaseEnv } from "@/lib/env";
import {
  MAX_UNIT_PHOTOS,
  type UnitPhotoRow,
  isLoopbackUrl,
  photoMoveNeighbour,
  unitPhotoFolder,
  unitPhotoPublicUrl,
} from "@/lib/unit-photos";
import { PhotoItem } from "@/app/dashboard/units/[unitId]/photos/photo-item";
import { PhotoUploader } from "@/app/dashboard/units/[unitId]/photos/photo-uploader";

// The unit's listing photos (issue #256). `unit` was read under RLS, so the upload folder is
// derived on the server from its tenant_id, never from the browser.
export function PhotosSection({
  unit,
  photos,
}: {
  unit: { id: string; tenant_id: string };
  photos: UnitPhotoRow[];
}) {
  const supabaseUrl = photos.length > 0 ? supabaseEnv().url : "";
  return (
    <Card size="3" mt="5" asChild>
      <section aria-labelledby="unit-photos-heading">
        <Heading as="h2" id="unit-photos-heading" size="5" mb="2">
          Photos
        </Heading>
        <Text as="p" size="2" color="gray" mb="3">
          The first photo is the cover. JPEG, PNG or WebP, up to 5 MB each, at most{" "}
          {MAX_UNIT_PHOTOS} photos.
        </Text>
        <PhotoUploader
          unitId={unit.id}
          folder={unitPhotoFolder(unit.tenant_id, unit.id)}
          remaining={MAX_UNIT_PHOTOS - photos.length}
        />
        <Box mt="4">
          {photos.length === 0 ? (
            <Text as="p" color="gray" size="2">
              No photos yet.
            </Text>
          ) : (
            <Flex asChild direction="column" gap="4" p="0" m="0" style={{ listStyle: "none" }}>
              <ol>
                {photos.map((photo, index) => {
                  const url = unitPhotoPublicUrl(supabaseUrl, photo.storage_path);
                  return (
                    <li key={photo.id}>
                      <PhotoItem
                        unitId={unit.id}
                        photo={{
                          id: photo.id,
                          url,
                          alt_text: photo.alt_text,
                          unoptimized: isLoopbackUrl(url),
                        }}
                        index={index}
                        canMoveUp={photoMoveNeighbour(photos, photo.id, "up") !== null}
                        canMoveDown={photoMoveNeighbour(photos, photo.id, "down") !== null}
                      />
                    </li>
                  );
                })}
              </ol>
            </Flex>
          )}
        </Box>
      </section>
    </Card>
  );
}
