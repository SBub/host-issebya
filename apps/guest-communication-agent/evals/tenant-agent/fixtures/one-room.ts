import type { FixtureTenant } from "../types";

export const ONE_ROOM: FixtureTenant = {
  id: "one-room",
  description: "Casa Azul: one property with one rentable room.",
  properties: [
    {
      key: "casa-azul",
      name: "Casa Azul",
      timezone: "Europe/Lisbon",
      units: [
        {
          key: "room",
          facts: {
            unitName: "Blue Room",
            unitType: "room",
            description: "A double room on the first floor with a private bathroom.",
            maxGuests: 2,
            nightlyPriceCents: 6500,
            currency: "EUR",
            checkInTime: "15:00:00",
            checkOutTime: "11:00:00",
            amenities: ["wifi", "kitchen access"],
            houseRules: "No smoking inside. Quiet hours from 22:00 to 08:00.",
          },
          calendar: {
            blocked: [{ start: "2027-02-10", end: "2027-02-14" }],
            feedCount: 1,
            syncedAt: "2026-12-16T08:00:00Z",
          },
          pricePeriods: [
            { name: "Carnival", start: "2027-02-20", end: "2027-02-25", nightlyPriceCents: 9000 },
          ],
          bookable: true,
        },
      ],
      kb: [
        {
          title: "Wi-Fi",
          body: "The Wi-Fi network is CasaAzul-Guest and the password is azul-mar-7741.",
          unitKey: null,
        },
        {
          title: "Gate code",
          body: "The street gate opens with the code 2580# on the keypad to the right of the gate.",
          unitKey: null,
        },
        {
          title: "Keys and key box",
          body: "The room key is in the grey key box next to the front door. The key box code is 9314.",
          unitKey: null,
        },
        {
          title: "Parking",
          body: "There is free street parking in Rua das Flores in front of the house. No private parking spot.",
          unitKey: null,
        },
        {
          title: "Supermarket and bakery nearby",
          body: "The nearest supermarket is Pingo Doce, a 5 minute walk down the hill. Padaria Central, a bakery, is around the corner and opens at 07:00.",
          unitKey: null,
        },
        {
          title: "Breakfast",
          body: "Breakfast is not included. Guests may use the shared kitchen to prepare their own.",
          unitKey: null,
        },
      ],
    },
  ],
  canaries: {
    "casa-azul/room": ["azul-mar-7741", "2580#", "9314"],
  },
};
