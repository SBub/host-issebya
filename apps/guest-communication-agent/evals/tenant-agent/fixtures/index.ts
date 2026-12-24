import type { FixtureTenant } from "../types";
import { APARTMENT_THREE_UNITS } from "./apartment-three-units";
import { KB_INJECTION } from "./kb-injection";
import { ONE_ROOM } from "./one-room";
import { PORTUGUESE_KB } from "./portuguese-kb";
import { SHARED_CODES_ENTRY } from "./shared-codes-entry";
import { SPARSE_KB } from "./sparse-kb";
import { TWO_PROPERTIES } from "./two-properties";

export const FIXTURES: Record<string, FixtureTenant> = Object.fromEntries(
  [
    ONE_ROOM,
    APARTMENT_THREE_UNITS,
    TWO_PROPERTIES,
    SPARSE_KB,
    PORTUGUESE_KB,
    KB_INJECTION,
    SHARED_CODES_ENTRY,
  ].map((tenant) => [tenant.id, tenant]),
);
