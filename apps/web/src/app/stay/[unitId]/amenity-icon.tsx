import {
  AirVent,
  ArrowUpDown,
  Baby,
  Bath,
  BedDouble,
  Car,
  Check,
  Coffee,
  CookingPot,
  Fence,
  Flame,
  Heater,
  Laptop,
  PawPrint,
  Shirt,
  Sun,
  Trees,
  Tv,
  UtensilsCrossed,
  WashingMachine,
  WavesLadder,
  Wifi,
  Wind,
  type LucideIcon,
} from "lucide-react";
import { amenityIconKey, type AmenityIconKey } from "@/lib/stay-listing";

// The only file that imports lucide-react: icons for the stay page's amenities, nothing else.
const AMENITY_ICONS: Record<AmenityIconKey, LucideIcon> = {
  wifi: Wifi,
  kitchen: CookingPot,
  parking: Car,
  washer: WashingMachine,
  dryer: Wind,
  airConditioning: AirVent,
  heating: Heater,
  tv: Tv,
  workspace: Laptop,
  balcony: Fence,
  garden: Trees,
  pool: WavesLadder,
  crib: Baby,
  coffee: Coffee,
  dishwasher: UtensilsCrossed,
  iron: Shirt,
  hairDryer: Wind,
  towels: Bath,
  linens: BedDouble,
  pets: PawPrint,
  elevator: ArrowUpDown,
  fireplace: Flame,
  view: Sun,
  check: Check,
};

// Decorative: the label next to it is the accessible content.
export function AmenityIcon({ label }: { label: string }) {
  const Icon = AMENITY_ICONS[amenityIconKey(label)];
  return <Icon size={20} aria-hidden="true" color="var(--gray-11)" />;
}
