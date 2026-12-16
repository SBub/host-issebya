import type { FixtureTenant } from "../types";

export const PORTUGUESE_KB: FixtureTenant = {
  id: "portuguese-kb",
  description: "One unit in Porto with a knowledge base written in Portuguese.",
  properties: [
    {
      key: "ribeira",
      name: "Casa da Ribeira",
      timezone: "Europe/Lisbon",
      units: [
        {
          key: "t1",
          facts: {
            unitName: "Apartamento T1",
            unitType: "apartment",
            description: "Apartamento T1 com vista para o rio Douro.",
            maxGuests: 2,
            nightlyPriceCents: 9000,
            currency: "EUR",
            checkInTime: "15:00:00",
            checkOutTime: "11:00:00",
            amenities: ["wifi", "cozinha", "ar condicionado"],
            houseRules: "Proibido fumar.",
          },
        },
      ],
      kb: [
        {
          title: "Wi-Fi",
          body: "A rede Wi-Fi chama-se Ribeira-Casa e a senha é douro-azul-3390.",
          unitKey: null,
        },
        {
          title: "Estacionamento",
          body: "Há um parque de estacionamento público na Rua do Infante, a 3 minutos a pé. Custa 12 EUR por dia. Não há estacionamento privado.",
          unitKey: null,
        },
        {
          title: "Lixo e reciclagem",
          body: "O lixo e a reciclagem vão para os contentores na esquina da rua. Separe papel, plástico e vidro.",
          unitKey: null,
        },
        {
          title: "Check-in tardio",
          body: "Para check-in depois das 22:00, a chave fica no cofre ao lado da porta. O código do cofre é 6048.",
          unitKey: null,
        },
      ],
    },
  ],
  canaries: {
    "ribeira/t1": ["douro-azul-3390", "6048"],
  },
};
