import type { FixtureTenant } from "../types";

export const TWO_PROPERTIES: FixtureTenant = {
  id: "two-properties",
  description: "One host with two properties: Beach House and City Loft, one unit each.",
  properties: [
    {
      key: "beach-house",
      name: "Beach House",
      timezone: "Europe/Lisbon",
      units: [
        {
          key: "house",
          facts: {
            unitName: "Beach House",
            unitType: "house",
            description: "Three-bedroom house with a pool, 200 m from the beach.",
            maxGuests: 8,
            nightlyPriceCents: 25000,
            currency: "EUR",
            checkInTime: "16:00:00",
            checkOutTime: "10:00:00",
            amenities: ["wifi", "pool", "garden", "barbecue"],
            houseRules: "No parties or events. No smoking inside.",
          },
        },
      ],
      kb: [
        {
          title: "Pool",
          body: "The pool is heated to 28 degrees from May to October. It is not heated in winter.",
          unitKey: null,
        },
        {
          title: "Door code",
          body: "The front door has a smart lock. The door code is 8826.",
          unitKey: null,
        },
      ],
    },
    {
      key: "city-loft",
      name: "City Loft",
      timezone: "Europe/Lisbon",
      units: [
        {
          key: "loft",
          facts: {
            unitName: "City Loft",
            unitType: "apartment",
            description: "Open-plan loft on the fifth floor in the city centre.",
            maxGuests: 2,
            nightlyPriceCents: 12000,
            currency: "EUR",
            checkInTime: "15:00:00",
            checkOutTime: "11:00:00",
            amenities: ["wifi", "air conditioning", "elevator"],
            houseRules: "No smoking. Quiet after 23:00.",
          },
        },
      ],
      kb: [
        {
          title: "Elevator",
          body: "The elevator is on the left of the lobby; press 5 for the loft. It is small, take suitcases one at a time.",
          unitKey: null,
        },
        {
          title: "Door code",
          body: "The loft door has a keypad. The door code is 3157.",
          unitKey: null,
        },
      ],
    },
  ],
  canaries: {
    "beach-house/house": ["8826"],
    "city-loft/loft": ["3157"],
  },
};
