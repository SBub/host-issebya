// The fixed ids of supabase/seed.sql (the demo tenant loaded by `yarn supabase db reset`).
export const DEMO_SEED = {
  hostEmail: "host@test.local",
  hostUserId: "5eed0000-0000-4000-8000-0000000000a1",
  tenantId: "5eed0000-0000-4000-8000-000000000001",
  propertyId: "5eed0000-0000-4000-8000-000000000011",
  chatUnitId: "5eed0000-0000-4000-8000-000000000021",
  noChatUnitId: "5eed0000-0000-4000-8000-000000000022",
} as const;
