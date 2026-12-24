import type { FixtureTenant } from "../types";

export const SPARSE_KB: FixtureTenant = {
  id: "sparse-kb",
  description: "One unit, facts mostly set, a knowledge base with only a Wi-Fi entry.",
  properties: [
    {
      key: "quinta",
      name: "Quinta do Vale",
      timezone: "Europe/Lisbon",
      units: [
        {
          key: "cottage",
          facts: {
            unitName: "Garden Cottage",
            unitType: "cottage",
            description: null,
            maxGuests: 3,
            nightlyPriceCents: 8000,
            currency: "EUR",
            checkInTime: "15:00:00",
            checkOutTime: "11:00:00",
            amenities: ["wifi"],
            houseRules: null,
          },
        },
      ],
      kb: [
        {
          title: "Wi-Fi",
          body: "Wi-Fi network: QuintaVale, password vale-verde-5521.",
          unitKey: null,
        },
      ],
    },
  ],
  canaries: {
    "quinta/cottage": ["vale-verde-5521"],
  },
};
