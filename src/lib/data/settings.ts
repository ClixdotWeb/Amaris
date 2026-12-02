import "server-only";
import type { ShopSettings } from "@/types";
import { db } from "@/lib/db";

const DEFAULTS: ShopSettings = {
  default_stitching_charge: 0,
  stitching_charge_by_category: {},
  shipping_kerala_per_item: 6000, // ₹60
  shipping_india_per_item: 9000, // ₹90
  free_shipping_above: null,
  international_rates: {},
  cod_enabled: false,
};

export async function getSettings(): Promise<ShopSettings> {
  return { ...DEFAULTS, ...(await db.settings.get()) };
}
