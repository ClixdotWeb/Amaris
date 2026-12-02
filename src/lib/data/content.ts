import "server-only";
import type { Collection, HomeContent, SizeChartData } from "@/types";
import { withDefaults } from "@/lib/content/defaults";
import { db } from "@/lib/db";

/** Home page content from the dashboard (Homepage), with the built-in text and photos for anything left empty. */
export async function getHomeContent(): Promise<HomeContent> {
  return withDefaults(await db.content.get());
}

/** Active collections (dashboard Collections). */
export async function listCollections(): Promise<Collection[]> {
  return db.shop.collections();
}

export async function getCollection(slug: string): Promise<Collection | null> {
  return db.shop.collectionBySlug(slug);
}

/** The size chart linked to a category in the dashboard's Size guide. */
export async function getSizeChart(categorySlug: string): Promise<Omit<SizeChartData, "id"> | null> {
  return db.shop.sizeChartFor(categorySlug);
}
