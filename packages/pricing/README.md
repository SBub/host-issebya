# pricing

Single source of truth for issebya.homes room pricing. Exports one constant,
`ROOM_PRICING`, a flat rate config with no per-room or seasonal
differentiation:

```ts
export const ROOM_PRICING = {
  basePrice: 75, // per night, in euros
  currency: "EUR",
  touristTax: 2, // per person per night, in euros
  touristTaxNights: 3, // number of nights the tourist tax applies to
} as const;
```

There's no build step: `package.json` points `main`/`types` straight at
`src/index.ts`, and consumers import the TypeScript source directly through
the workspace.

## Usage

```ts
import { ROOM_PRICING } from "pricing";
```

## Who consumes this

Nothing in this repo imports this package now. The tenant agent and the web app read prices per
unit from the database.
