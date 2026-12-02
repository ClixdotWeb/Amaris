import "server-only";
import { DATA_BACKEND } from "@/lib/data/mode";
import type { NotifyStore } from "./types";
import { devNotifyStore } from "./store.dev";
import { pgNotifyStore } from "./store.pg";

/**
 * The message queue and log, and saved carts. Kept in their own tables (not in the shop's in-memory data), so
 * sending messages never slows the shop and several copies of the app can share one queue.
 */
export const notifyStore: NotifyStore = DATA_BACKEND === "postgres" ? pgNotifyStore : devNotifyStore;
