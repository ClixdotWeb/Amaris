import "server-only";
import { randomUUID } from "node:crypto";
import type { Address, Category, Coupon, OrderWithItems, ProductWithRelations, Review, StockMovement } from "@/types";
import { LOW_STOCK_THRESHOLD, type AdminDb, type CodReplyResult, type CustomerAccount, type CustomerRow, type PayResult, type ProductionRow, type StockRow } from "../types";
import type { DevCustomer, DevData } from "./store";
import { mutateStore, readStore } from "../store";
import { addEvent, orderWithItems, paginate, statusOf, variantLabel, withRelations } from "./helpers";
import { couponHeldUp, couponUsedUp, expireUnpaid, moveStock, restartHold, shortItems } from "./stock";
import { effectivePrice } from "@/lib/pricing";
import { SALE_STATUSES, salesAt } from "@/lib/admin/orderStatus";
import { istDay } from "@/lib/admin/dates";
import { indianPhone } from "@/lib/notifications/phone";

/**
 * Dev store for Phases 3–11: inventory, categories, collections, size guide, customers, coupons,
 * home page content, reviews, the stitching queue, reports, and the storefront's read-only views.
 */

const DAY = 86_400_000;
/** Made-to-order lines are due 60 days after the order was paid. */
export const PRODUCTION_DAYS = 60;

class StoreError extends Error {}

function uniqueSlugIn<T extends { id: string; slug: string }>(rows: T[], base: string, exceptId?: string) {
  const root = base || "item";
  let slug = root;
  for (let n = 2; rows.some((r) => r.slug === slug && r.id !== exceptId); n++) slug = `${root}-${n}`;
  return slug;
}

/** Swap an item with its neighbour in a list ordered by sort_order, then renumber 0…n. */
function moveIn<T extends { id: string; sort_order: number }>(rows: T[], id: string, dir: -1 | 1) {
  const list = [...rows].sort((a, b) => a.sort_order - b.sort_order);
  const i = list.findIndex((r) => r.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  list.forEach((r, n) => (r.sort_order = n));
}

const isLive = (d: DevData, p: { status?: string; is_active: boolean; deleted_at?: string | null; category_id: string }) => {
  const cat = d.categories.find((c) => c.id === p.category_id);
  return statusOf(p as never) === "published" && !p.deleted_at && cat?.is_visible !== false;
};

/** What the storefront shows: sale price applied, regular price struck through. */
function toShop(p: ProductWithRelations): ProductWithRelations {
  const e = effectivePrice(p);
  return { ...p, price: e.price, compare_at_price: e.compareAt };
}

/* ───── Customers ───── */
function account(c: DevCustomer): CustomerAccount {
  return {
    id: c.id,
    email: c.email,
    full_name: c.full_name,
    phone: c.phone,
    is_blocked: !!c.is_blocked,
    email_verified_at: c.email_verified_at ?? null,
    password_hash: c.password_hash ?? null,
    addresses: [...(c.addresses ?? [])].sort((a, b) => Number(b.is_default) - Number(a.is_default)),
  };
}

function customerRow(d: DevData, c: DevCustomer): CustomerRow {
  const orders = d.orders.filter((o) => o.user_id === c.id);
  const paid = orders.filter((o) => SALE_STATUSES.includes(o.status));
  return {
    id: c.id,
    full_name: c.full_name,
    email: c.email,
    phone: c.phone,
    created_at: c.created_at,
    is_blocked: !!c.is_blocked,
    notes: c.notes ?? null,
    orders: orders.length,
    spent: paid.reduce((s, o) => s + o.total, 0),
    last_order_at: orders.map(salesAt).sort().at(-1) ?? null,
  };
}

/* ───── Stitching queue ───── */
const PRODUCTION_ORDER_STATUSES = ["paid", "processing"];
function productionRows(d: DevData): ProductionRow[] {
  const rows: ProductionRow[] = [];
  for (const o of d.orders) {
    if (!PRODUCTION_ORDER_STATUSES.includes(o.status)) continue;
    for (const item of d.order_items.filter((i) => i.order_id === o.id && i.dispatch_type === "made_to_order")) {
      rows.push({
        item: { ...item, production_status: item.production_status ?? "not_started" },
        order: { id: o.id, order_number: o.order_number, created_at: o.created_at, status: o.status, customer: o.shipping_address.full_name, phone: o.phone },
        due_at: new Date(new Date(salesAt(o)).getTime() + PRODUCTION_DAYS * DAY).toISOString(),
      });
    }
  }
  return rows.sort((a, b) => a.due_at.localeCompare(b.due_at));
}

/* ───── Inventory ───── */
function stockRows(d: DevData): StockRow[] {
  const rows: StockRow[] = [];
  for (const p of d.products) {
    if (p.deleted_at || p.product_type === "custom_made") continue;
    const cat = d.categories.find((c) => c.id === p.category_id);
    const imgs = d.images.filter((i) => i.product_id === p.id).sort((a, b) => a.sort_order - b.sort_order);
    const base = {
      productId: p.id,
      name: p.name,
      sku: p.sku ?? null,
      category: cat?.name ?? "",
      image: imgs[0] ? (imgs[0].thumb_url ?? imgs[0].url) : null,
      unit: (p.product_type === "running_material" ? "m" : "pcs") as StockRow["unit"],
      status: statusOf(p),
    };
    const vs = d.variants.filter((v) => v.product_id === p.id);
    if (vs.length) for (const v of vs) rows.push({ ...base, variantId: v.id, label: variantLabel(v), stock: v.stock_qty });
    else rows.push({ ...base, variantId: null, label: null, stock: p.stock_qty });
  }
  return rows;
}

export const extra: Pick<
  AdminDb,
  "categories" | "inventory" | "collections" | "sizeCharts" | "customers" | "coupons" | "content" | "reviews" | "production" | "reports" | "shop" | "accounts"
> = {
  categories: {
    async list() {
      return [...(await readStore()).categories].sort((a, b) => a.sort_order - b.sort_order);
    },
    async save(input) {
      try {
        const id = await mutateStore((d) => {
          const slug = uniqueSlugIn(d.categories, input.slug, input.id);
          if (input.id) {
            const c = d.categories.find((x) => x.id === input.id);
            if (!c) throw new StoreError("This category no longer exists.");
            // The product type decides the purchase options; it can't change once products use it
            if (c.product_type !== input.product_type && d.products.some((p) => p.category_id === c.id && !p.deleted_at))
              throw new StoreError("The product type can't change while the category has products.");
            Object.assign(c, { ...input, slug });
            return c.id;
          }
          const c: Category = {
            id: randomUUID(),
            name: input.name,
            slug,
            product_type: input.product_type,
            description: input.description,
            image_url: input.image_url,
            is_visible: input.is_visible,
            sort_order: d.categories.length,
          };
          d.categories.push(c);
          return c.id;
        });
        return { ok: true, id };
      } catch (e) {
        if (e instanceof StoreError) return { ok: false, error: e.message };
        throw e;
      }
    },
    async move(id, dir) {
      await mutateStore((d) => moveIn(d.categories, id, dir));
    },
    async remove(id) {
      const d = await readStore();
      const n = d.products.filter((p) => p.category_id === id).length;
      if (n) return { ok: false, error: `It still has ${n} product${n === 1 ? "" : "s"} (including deleted ones). Move them first.` };
      await mutateStore((dd) => {
        dd.categories = dd.categories.filter((c) => c.id !== id);
        dd.categories.sort((a, b) => a.sort_order - b.sort_order).forEach((c, i) => (c.sort_order = i));
        dd.size_charts.forEach((s) => (s.category_slugs = s.category_slugs.filter((x) => d.categories.find((c) => c.id === id)?.slug !== x)));
      });
      return { ok: true };
    },
    async productCounts() {
      const out: Record<string, number> = {};
      for (const p of (await readStore()).products) if (!p.deleted_at) out[p.category_id] = (out[p.category_id] ?? 0) + 1;
      return out;
    },
  },

  inventory: {
    async list(f) {
      const d = await readStore();
      const q = f.q?.trim().toLowerCase();
      const cat = f.categorySlug ? d.categories.find((c) => c.slug === f.categorySlug) : null;
      const low = d.settings.low_stock_threshold ?? LOW_STOCK_THRESHOLD;
      const rows = stockRows(d)
        .filter((r) => !cat || r.category === cat.name)
        .filter((r) => !q || r.name.toLowerCase().includes(q) || (r.sku ?? "").toLowerCase().includes(q) || (r.label ?? "").toLowerCase().includes(q))
        .filter((r) =>
          f.stock === "out" ? r.stock <= 0 : f.stock === "low" ? r.stock > 0 && r.stock <= low : f.stock === "in" ? r.stock > low : true,
        )
        .sort((a, b) => a.name.localeCompare(b.name) || (a.label ?? "").localeCompare(b.label ?? ""));
      return paginate(rows, f.page, f.pageSize ?? 30);
    },
    async lowAfterSale(orderId, threshold) {
      const d = await readStore();
      const items = new Set(d.order_items.filter((i) => i.order_id === orderId).map((i) => i.id));
      return d.stock_movements.filter((m) => m.reason === "sale" && m.order_item_id && items.has(m.order_item_id) && m.stock_after <= threshold && m.stock_after - m.change > threshold);
    },
    async adjust(a, actor) {
      try {
        return await mutateStore((d) => {
          const p = d.products.find((x) => x.id === a.productId && !x.deleted_at);
          if (!p) throw new StoreError("This product no longer exists.");
          const v = a.variantId ? d.variants.find((x) => x.id === a.variantId && x.product_id === p.id) : null;
          if (a.variantId && !v) throw new StoreError("This size / colour no longer exists.");
          const metres = p.product_type === "running_material";
          const before = v ? v.stock_qty : p.stock_qty;
          let after = a.mode === "set" ? a.amount : before + a.amount;
          after = metres ? Math.round(after * 10) / 10 : Math.round(after);
          if (after < 0) throw new StoreError(`That would take stock below zero (now ${before}).`);
          if (after > 100_000) throw new StoreError("That's more than 100,000.");
          if (after === before) throw new StoreError("Stock is already at that figure.");
          if (v) v.stock_qty = after;
          else p.stock_qty = after;
          const movement: StockMovement = {
            id: randomUUID(),
            product_id: p.id,
            product_name: p.name,
            variant_id: v?.id ?? null,
            label: v ? variantLabel(v) : null,
            change: Math.round((after - before) * 10) / 10,
            stock_after: after,
            reason: a.reason,
            note: a.note,
            actor_email: actor,
            created_at: new Date().toISOString(),
          };
          d.stock_movements.push(movement);
          return { ok: true as const, stock: after, movement };
        });
      } catch (e) {
        if (e instanceof StoreError) return { ok: false, error: e.message };
        throw e;
      }
    },
    async history(f) {
      const rows = (await readStore())
        .stock_movements.filter((m) => !f.productId || m.product_id === f.productId)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      return paginate(rows, f.page, f.pageSize ?? 30);
    },
  },

  collections: {
    async list() {
      return [...(await readStore()).collections].sort((a, b) => a.sort_order - b.sort_order);
    },
    async get(id) {
      return (await readStore()).collections.find((c) => c.id === id) ?? null;
    },
    async save(input) {
      try {
        const id = await mutateStore((d) => {
          const slug = uniqueSlugIn(d.collections, input.slug, input.id);
          const ids = [...new Set(input.product_ids)].filter((pid) => d.products.some((p) => p.id === pid));
          if (input.id) {
            const c = d.collections.find((x) => x.id === input.id);
            if (!c) throw new StoreError("This collection no longer exists.");
            Object.assign(c, { ...input, slug, product_ids: ids });
            return c.id;
          }
          const id = randomUUID();
          d.collections.push({ ...input, id, slug, product_ids: ids, sort_order: d.collections.length, created_at: new Date().toISOString() });
          return id;
        });
        return { ok: true, id };
      } catch (e) {
        if (e instanceof StoreError) return { ok: false, error: e.message };
        throw e;
      }
    },
    async move(id, dir) {
      await mutateStore((d) => moveIn(d.collections, id, dir));
    },
    async remove(id) {
      await mutateStore((d) => {
        d.collections = d.collections.filter((c) => c.id !== id);
        d.content.featured_collection_ids = d.content.featured_collection_ids.filter((x) => x !== id);
      });
    },
  },

  sizeCharts: {
    async list() {
      return (await readStore()).size_charts;
    },
    async get(id) {
      return (await readStore()).size_charts.find((s) => s.id === id) ?? null;
    },
    async save(input) {
      const id = await mutateStore((d) => {
        // A category uses one chart: linking it here unlinks it from any other chart
        for (const s of d.size_charts) if (s.id !== input.id) s.category_slugs = s.category_slugs.filter((c) => !input.category_slugs.includes(c));
        if (input.id) {
          const s = d.size_charts.find((x) => x.id === input.id);
          if (s) {
            Object.assign(s, input);
            return s.id;
          }
        }
        const id = randomUUID();
        d.size_charts.push({ ...input, id });
        return id;
      });
      return { ok: true, id };
    },
    async remove(id) {
      await mutateStore((d) => {
        d.size_charts = d.size_charts.filter((s) => s.id !== id);
      });
    },
  },

  customers: {
    async list(f) {
      const d = await readStore();
      const q = f.q?.trim().toLowerCase();
      const digits = q?.replace(/\D/g, "");
      const rows = d.customers
        .map((c) => customerRow(d, c))
        .filter((c) => f.blocked === undefined || c.is_blocked === f.blocked)
        .filter((c) => !q || c.full_name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q) || (!!digits && digits.length >= 4 && c.phone.replace(/\D/g, "").includes(digits)))
        .sort((a, b) => (f.sort === "spent" ? b.spent - a.spent : f.sort === "orders" ? b.orders - a.orders : b.created_at.localeCompare(a.created_at)));
      return paginate(rows, f.page, f.pageSize ?? 25);
    },
    async get(id) {
      const d = await readStore();
      const c = d.customers.find((x) => x.id === id);
      if (!c) return null;
      const orders = d.orders
        .filter((o) => o.user_id === id)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((o) => orderWithItems(d, o.id)!) as OrderWithItems[];
      return { customer: customerRow(d, c), orders };
    },
    async update(id, patch) {
      return await mutateStore((d) => {
        const c = d.customers.find((x) => x.id === id);
        if (!c) return null;
        if (patch.is_blocked !== undefined) c.is_blocked = patch.is_blocked;
        if (patch.notes !== undefined) c.notes = patch.notes;
        return customerRow(d, c);
      });
    },
  },

  coupons: {
    async list() {
      return [...(await readStore()).coupons].sort((a, b) => b.created_at.localeCompare(a.created_at));
    },
    async get(id) {
      return (await readStore()).coupons.find((c) => c.id === id) ?? null;
    },
    async findByCode(code) {
      const c = code.trim().toUpperCase();
      return (await readStore()).coupons.find((x) => x.code === c) ?? null;
    },
    async save(input) {
      try {
        const id = await mutateStore((d) => {
          const code = input.code.trim().toUpperCase();
          if (d.coupons.some((c) => c.code === code && c.id !== input.id)) throw new StoreError(`The code ${code} is already used by another coupon.`);
          if (input.id) {
            const c = d.coupons.find((x) => x.id === input.id);
            if (!c) throw new StoreError("This coupon no longer exists.");
            Object.assign(c, { ...input, code });
            return c.id;
          }
          const c: Coupon = { ...input, code, id: randomUUID(), used_count: 0, created_at: new Date().toISOString() };
          d.coupons.push(c);
          return c.id;
        });
        return { ok: true, id };
      } catch (e) {
        if (e instanceof StoreError) return { ok: false, error: e.message };
        throw e;
      }
    },
    async remove(id) {
      await mutateStore((d) => {
        d.coupons = d.coupons.filter((c) => c.id !== id);
      });
    },
  },

  content: {
    async get() {
      return (await readStore()).content;
    },
    async save(c) {
      await mutateStore((d) => {
        d.content = c;
      });
    },
  },

  reviews: {
    async list(f) {
      const d = await readStore();
      const rows = d.reviews
        .filter((r) => !f.status || r.status === f.status)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((r) => {
          const p = d.products.find((x) => x.id === r.product_id);
          return { ...r, product_name: p?.name ?? "Deleted product", product_slug: p && !p.deleted_at ? p.slug : null };
        });
      return paginate(rows, f.page, f.pageSize ?? 25);
    },
    async setStatus(id, status) {
      return await mutateStore((d) => {
        const r = d.reviews.find((x) => x.id === id);
        if (!r) return null;
        r.status = status;
        return r;
      });
    },
    async remove(id) {
      return await mutateStore((d) => {
        const r = d.reviews.find((x) => x.id === id) ?? null;
        d.reviews = d.reviews.filter((x) => x.id !== id);
        return r;
      });
    },
    async counts() {
      const out: Record<Review["status"], number> = { pending: 0, approved: 0, hidden: 0 };
      for (const r of (await readStore()).reviews) out[r.status]++;
      return out;
    },
  },

  production: {
    async list(f) {
      const rows = productionRows((await readStore())).filter((r) => !f.status || r.item.production_status === f.status);
      return paginate(rows, f.page, f.pageSize ?? 30);
    },
    async get(itemId) {
      const d = await readStore();
      const item = d.order_items.find((i) => i.id === itemId);
      const o = item && d.orders.find((x) => x.id === item.order_id);
      if (!item || !o || item.dispatch_type !== "made_to_order") return null;
      return {
        item: { ...item, production_status: item.production_status ?? "not_started" },
        order: { id: o.id, order_number: o.order_number, created_at: o.created_at, status: o.status, customer: o.shipping_address.full_name, phone: o.phone },
        due_at: new Date(new Date(salesAt(o)).getTime() + PRODUCTION_DAYS * DAY).toISOString(),
      };
    },
    async update(itemId, patch) {
      const ok = await mutateStore((d) => {
        const item = d.order_items.find((i) => i.id === itemId && i.dispatch_type === "made_to_order");
        if (!item) return false;
        Object.assign(item, patch);
        return true;
      });
      return ok ? extra.production.get(itemId) : null;
    },
    async counts() {
      const out = { not_started: 0, cutting: 0, stitching: 0, ready: 0 };
      for (const r of productionRows((await readStore()))) out[r.item.production_status ?? "not_started"]++;
      return out;
    },
  },

  reports: {
    async sales(fromIso, toIso) {
      const d = await readStore();
      const orders = d.orders.filter((o) => SALE_STATUSES.includes(o.status) && salesAt(o) >= fromIso && salesAt(o) <= toIso);
      const ids = new Set(orders.map((o) => o.id));
      const items = d.order_items.filter((i) => ids.has(i.order_id));

      const days = new Map<string, { revenue: number; orders: number }>();
      for (let t = new Date(fromIso).getTime(); t <= new Date(toIso).getTime(); t += DAY) days.set(istDay(new Date(t).toISOString()), { revenue: 0, orders: 0 });
      days.set(istDay(toIso), days.get(istDay(toIso)) ?? { revenue: 0, orders: 0 });
      for (const o of orders) {
        const k = istDay(salesAt(o));
        const v = days.get(k) ?? { revenue: 0, orders: 0 };
        v.revenue += o.total;
        v.orders++;
        days.set(k, v);
      }

      const byProduct = new Map<string, { id: string | null; name: string; qty: number; revenue: number }>();
      const byCategory = new Map<string, { name: string; qty: number; revenue: number }>();
      const bySize = new Map<string, number>();
      for (const i of items) {
        const key = i.product_id ?? i.product_name;
        const qty = i.product_type === "running_material" ? (i.length_metres ?? 0) * i.quantity : i.quantity;
        const p = byProduct.get(key) ?? { id: i.product_id, name: i.product_name, qty: 0, revenue: 0 };
        p.qty += qty;
        p.revenue += i.line_total;
        byProduct.set(key, p);
        const prod = d.products.find((x) => x.id === i.product_id);
        const cat = d.categories.find((c) => c.id === prod?.category_id)?.name ?? "Other";
        const c = byCategory.get(cat) ?? { name: cat, qty: 0, revenue: 0 };
        c.qty += i.quantity;
        c.revenue += i.line_total;
        byCategory.set(cat, c);
        const size = i.size ?? (i.sizing?.mode === "standard" ? i.sizing.size : i.sizing ? "Custom" : null);
        if (size) bySize.set(size, (bySize.get(size) ?? 0) + i.quantity);
      }

      const revenue = orders.reduce((s, o) => s + o.total, 0);
      return {
        kpis: {
          revenue,
          orders: orders.length,
          aov: orders.length ? Math.round(revenue / orders.length) : 0,
          items: items.reduce((s, i) => s + i.quantity, 0),
          stitching: orders.reduce((s, o) => s + o.stitching_total, 0),
        },
        byDay: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, ...v })),
        byProduct: [...byProduct.values()].sort((a, b) => b.revenue - a.revenue),
        byCategory: [...byCategory.values()].sort((a, b) => b.revenue - a.revenue),
        bySize: [...bySize.entries()].map(([size, qty]) => ({ size, qty })).sort((a, b) => b.qty - a.qty),
      };
    },
  },

  shop: {
    async products(f) {
      const d = await readStore();
      const col = f.collectionSlug ? d.collections.find((c) => c.slug === f.collectionSlug && c.is_active) : null;
      if (f.collectionSlug && !col) return { products: [], count: 0 };
      const q = f.query?.toLowerCase().trim();
      const cats = new Map(d.categories.map((c) => [c.id, c]));
      const inCol = col ? new Set(col.product_ids) : null;
      // Filter and sort the plain rows first; photos and sizes are added only for the page shown (much faster)
      const list = d.products.filter((p) => {
        if (!isLive(d, p)) return false;
        const cat = cats.get(p.category_id);
        if (f.categorySlug && cat?.slug !== f.categorySlug) return false;
        if (f.newArrivals && !p.is_new_arrival) return false;
        if (f.hotDeals && !p.is_hot_deal) return false;
        if (f.premium && !p.is_premium) return false;
        if (inCol && !inCol.has(p.id)) return false;
        if (q && !p.name.toLowerCase().includes(q) && !(cat?.name ?? "").toLowerCase().includes(q) && !(p.tags ?? []).some((t) => t.toLowerCase().includes(q))) return false;
        return true;
      });
      const price = (p: (typeof list)[number]) => effectivePrice(p).price;
      list.sort((x, y) =>
        f.sort === "price_asc"
          ? price(x) - price(y)
          : f.sort === "price_desc"
            ? price(y) - price(x)
            : col && !f.sort
              ? col.product_ids.indexOf(x.id) - col.product_ids.indexOf(y.id)
              : y.created_at.localeCompare(x.created_at),
      );
      const offset = f.offset ?? 0;
      const page = list.slice(offset, offset + (f.limit ?? 24));
      return { products: page.map((p) => toShop(withRelations(d, p.id)!)), count: list.length };
    },
    async productBySlug(slug) {
      const d = await readStore();
      const p = d.products.find((x) => x.slug === slug && isLive(d, x));
      return p ? toShop(withRelations(d, p.id)!) : null;
    },
    async productsByIds(ids) {
      const d = await readStore();
      return d.products.filter((p) => ids.includes(p.id) && isLive(d, p)).map((p) => toShop(withRelations(d, p.id)!));
    },
    async categories() {
      return (await readStore())
        .categories.filter((c) => c.is_visible !== false)
        .sort((a, b) => a.sort_order - b.sort_order);
    },
    async collections() {
      return (await readStore())
        .collections.filter((c) => c.is_active)
        .sort((a, b) => a.sort_order - b.sort_order);
    },
    async collectionBySlug(slug) {
      return (await readStore()).collections.find((c) => c.slug === slug && c.is_active) ?? null;
    },
    async sizeChartFor(categorySlug) {
      return (await readStore()).size_charts.find((s) => s.category_slugs.includes(categorySlug)) ?? null;
    },
    async reviewsFor(productId) {
      return (await readStore())
        .reviews.filter((r) => r.product_id === productId && r.status === "approved")
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
    },
    async addReview(r) {
      await mutateStore((d) => {
        d.reviews.push({ ...r, id: randomUUID(), status: "pending", created_at: new Date().toISOString() });
      });
    },
    async createOrder(o) {
      try {
        return await mutateStore((d) => {
          expireUnpaid(d);
          const email = o.email.trim().toLowerCase();
          let customer = o.customer_id ? d.customers.find((c) => c.id === o.customer_id) : d.customers.find((c) => c.email.toLowerCase() === email);
          if (o.customer_id && !customer) throw new StoreError("Please log in again.");
          if (customer?.is_blocked || d.customers.some((c) => c.is_blocked && c.email.toLowerCase() === email))
            throw new StoreError("We can't take orders from this account. Please contact us.");
          // "Place order" pressed again (back button, double tap) with nothing changed: the same unpaid order
          // Found by this browser's orders cookie, or by the checkout page's attempt id (a second request sent before the
          // first one's answer arrived). Never by email alone: another person with the same email gets their own order.
          if (o.checkout_hash && (o.reuse_ids?.length || o.attempt_id)) {
            const same = d.orders.find(
              (x) =>
                (o.reuse_ids?.includes(x.id) || (!!o.attempt_id && x.attempt_id === o.attempt_id)) &&
                x.status === "pending_payment" &&
                x.checkout_hash === o.checkout_hash &&
                x.email === email,
            );
            // Only while its items and coupon are still free: other customers may hold them now (its own hold may have ended).
            // Otherwise it is not reused, and the checks below decide as for any new order.
            const stillFree =
              same &&
              !shortItems(d, d.order_items.filter((i) => i.order_id === same.id), email, same.id).length &&
              !(same.coupon_code && couponUsedUp(d, same.coupon_code, email, same.id));
            if (same && stillFree) {
              restartHold(same); // the customer is paying again now: hold its items and coupon again (up to 40 min after placing)
              return { ok: true as const, id: same.id, order_number: same.order_number, reused: true };
            }
          }
          const short = shortItems(d, o.items, email);
          if (short.length) throw new StoreError(`${short.join(", ")} ${short.length === 1 ? "does" : "do"} not have enough stock.`);
          // Checked again here, one order at a time: uses so far + other customers paying with it right now
          if (o.coupon_code && couponUsedUp(d, o.coupon_code, email)) throw new StoreError(`Coupon ${o.coupon_code}: This code has been fully used.`);
          if (!customer) {
            customer = { id: randomUUID(), full_name: o.full_name, email, phone: o.phone, created_at: new Date().toISOString(), is_blocked: false, notes: null };
            d.customers.push(customer);
          }
          let next = 1000;
          for (const x of d.orders) next = Math.max(next, Number(x.order_number.replace(/\D/g, "")) || 0);
          const id = randomUUID();
          const order_number = `AMR${next + 1}`;
          d.orders.push({
            id,
            order_number,
            user_id: customer.id,
            email,
            phone: o.phone,
            shipping_address: o.shipping_address,
            status: "pending_payment",
            subtotal: o.subtotal,
            stitching_total: o.stitching_total,
            shipping_fee: o.shipping_fee,
            discount: o.discount,
            coupon_code: o.coupon_code,
            total: o.total,
            is_international: o.is_international,
            carrier: o.is_international ? null : "India Post",
            consignment_number: null,
            dispatched_at: null,
            policies_accepted_at: new Date().toISOString(),
            customer_notes: o.customer_notes,
            admin_notes: null,
            whatsapp_consent: o.whatsapp_consent,
            whatsapp_consent_at: o.whatsapp_consent ? new Date().toISOString() : null,
            cart_id: o.cart_id,
            by_account: !!o.customer_id,
            checkout_hash: o.checkout_hash ?? null,
            attempt_id: o.attempt_id ?? null,
            paid_at: null,
            created_at: new Date().toISOString(),
          });
          for (const it of o.items)
            d.order_items.push({ ...it, id: randomUUID(), order_id: id, ...(it.dispatch_type === "made_to_order" ? { production_status: "not_started" as const } : {}) });
          return { ok: true as const, id, order_number };
        });
      } catch (e) {
        if (e instanceof StoreError) return { ok: false, error: e.message };
        throw e;
      }
    },
    async payOrder(id, paymentRef, cod) {
      return mutateStore((d): PayResult => {
        const o = d.orders.find((x) => x.id === id);
        if (!o) return { status: "not_found" };
        if (o.status !== "pending_payment") {
          if (cod || o.gateway_payment_id === paymentRef) return { status: "already", order: orderWithItems(d, id)! };
          // Real money for an order that was cancelled, or confirmed another way: never lose track of it
          const note = `Payment ${paymentRef} arrived when this order was already "${o.status}". Check it in the Cashfree dashboard and refund it if needed.`;
          const first = !(o.admin_notes ?? "").includes(paymentRef);
          if (first) o.admin_notes = [o.admin_notes, note].filter(Boolean).join("\n");
          return { status: "attention", order: orderWithItems(d, id)!, first };
        }
        const lines = d.order_items.filter((i) => i.order_id === id);
        const short = shortItems(d, lines, o.email);
        if (cod && short.length) return { status: "out_of_stock", error: `Sorry, ${short.join(", ")} just sold out.` };
        const coupon = o.coupon_code ? d.coupons.find((x) => x.code === o.coupon_code) : undefined;
        const couponOver = !!coupon && coupon.usage_limit != null && coupon.used_count >= coupon.usage_limit;
        // Cash on delivery isn't paid yet, so it can still be refused; an online payment at the discount already happened
        if (cod && couponOver) return { status: "refused", error: `Coupon ${coupon!.code} has just been fully used. Please place the order again without it.` };
        if (couponOver)
          o.admin_notes = [o.admin_notes, `Coupon ${coupon!.code} was used beyond its limit of ${coupon!.usage_limit} (paid before the limit was reached elsewhere).`].filter(Boolean).join("\n");
        if (short.length)
          o.admin_notes = [o.admin_notes, `Paid, but not enough stock for: ${short.join(", ")}. Get more, or refund those items.`].filter(Boolean).join("\n");
        // Cash on delivery: confirmed now, the money is collected by India Post on delivery
        o.status = "paid";
        o.payment_method = cod ? "cod" : "online";
        o.gateway_payment_id = cod ? null : paymentRef;
        if (cod?.fee) {
          o.cod_fee = cod.fee;
          o.total += cod.fee;
        }
        o.paid_at = new Date().toISOString(); // counts as a sale from now (created_at stays the time it was placed)
        if (cod) o.cod_confirmation = "pending";
        addEvent(o, cod ? "order_cod" : "order_paid");
        moveStock(d, id, -1, "sale", o.order_number);
        if (coupon) coupon.used_count++;
        return { status: "paid", order: orderWithItems(d, id)!, short, ...(couponOver ? { couponOver: coupon!.code } : {}) };
      });
    },
    async paymentFailed(id) {
      return mutateStore((d) => {
        const o = d.orders.find((x) => x.id === id);
        if (!o || o.status !== "pending_payment") return null;
        addEvent(o, "payment_failed");
        return orderWithItems(d, id);
      });
    },
    async codReply(id, yes) {
      return mutateStore((d): CodReplyResult => {
        const o = d.orders.find((x) => x.id === id);
        if (!o || o.payment_method !== "cod") return { status: "not_found" };
        const out = (status: "confirmed" | "cancelled" | "already" | "too_late") => ({ status, order: orderWithItems(d, id)! });
        if (o.cod_confirmation !== "pending") return out("already");
        o.cod_confirmed_at = new Date().toISOString();
        if (yes && (o.status === "cancelled" || o.status === "refunded")) return out("too_late");
        o.cod_confirmation = yes ? "confirmed" : "cancelled";
        if (yes) {
          addEvent(o, "cod_confirmed");
          return out("confirmed");
        }
        if (o.status !== "paid") return out("too_late"); // being prepared or sent
        o.status = "cancelled";
        o.admin_notes = [o.admin_notes, "Cancelled by the customer (cash on delivery not confirmed)."].filter(Boolean).join("\n");
        if (!o.stock_restored_at) {
          moveStock(d, id, 1, "cancelled", o.order_number);
          o.stock_restored_at = new Date().toISOString();
        }
        addEvent(o, "cancelled");
        return out("cancelled");
      });
    },
    async codPendingByPhone(phone) {
      const d = await readStore();
      return d.orders
        .filter((o) => o.cod_confirmation === "pending" && o.status !== "cancelled" && o.status !== "refunded" && indianPhone(o.phone) === phone)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((o) => orderWithItems(d, o.id)!);
    },
    async couponUsedUp(code, ownOrderIds) {
      return couponHeldUp(await readStore(), code, (o) => ownOrderIds.includes(o.id));
    },
    async holdForPayment(id) {
      return mutateStore((d): { ok: true } | { ok: false; error: string } => {
        const o = d.orders.find((x) => x.id === id);
        if (!o || o.status !== "pending_payment") return { ok: true }; // nothing to hold; the caller handles other statuses
        const short = shortItems(d, d.order_items.filter((i) => i.order_id === id), o.email, id);
        if (short.length) return { ok: false, error: `Sorry, ${short.join(", ")} just sold out.` };
        if (o.coupon_code && couponUsedUp(d, o.coupon_code, o.email, id))
          return { ok: false, error: `Coupon ${o.coupon_code} has just been fully used. Please place the order again without it.` };
        restartHold(o);
        return { ok: true };
      });
    },
    async claimGatewayOrder(id, expect, env) {
      return mutateStore((d) => {
        const o = d.orders.find((x) => x.id === id);
        if (!o || o.status !== "pending_payment") return null;
        const current = o.gateway_order_id ?? null;
        if (current !== expect) return current ? { cfOrderId: current, isNew: false } : null;
        // Cashfree ids: letters, digits, _ and -, 3–45 characters, unique per merchant (order number + part of our id)
        const n = (o.gateway_order_ids?.length ?? 0) + 1;
        const cfOrderId = `${o.order_number}_${o.id.replace(/-/g, "").slice(0, 12)}${n > 1 ? `_${n}` : ""}`;
        o.payment_gateway = "cashfree";
        if (env) o.gateway_env = env;
        o.gateway_order_id = cfOrderId;
        o.gateway_order_ids = [...(o.gateway_order_ids ?? []), cfOrderId];
        return { cfOrderId, isNew: true };
      });
    },
    async orderByGatewayOrderId(cfOrderId) {
      const d = await readStore();
      const o = d.orders.find((x) => x.gateway_order_ids?.includes(cfOrderId));
      return o ? orderWithItems(d, o.id) : null;
    },
    async pendingGatewayOrders(sinceIso) {
      const d = await readStore();
      return d.orders.filter((o) => o.status === "pending_payment" && o.gateway_order_ids?.length && o.created_at >= sinceIso).map((o) => orderWithItems(d, o.id)!);
    },
    async orderByNumber(number) {
      const d = await readStore();
      const o = d.orders.find((x) => x.order_number === number);
      return o ? orderWithItems(d, o.id) : null;
    },
    async ordersOf(customerId) {
      const d = await readStore();
      const c = d.customers.find((x) => x.id === customerId);
      if (!c) return [];
      return d.orders
        .filter((o) => o.user_id === customerId && o.status !== "pending_payment" && (o.by_account || !!c.email_verified_at))
        .sort((a, b) => salesAt(b).localeCompare(salesAt(a)))
        .map((o) => orderWithItems(d, o.id)!);
    },
  },

  accounts: {
    async byId(id) {
      const c = (await readStore()).customers.find((x) => x.id === id);
      return c ? account(c) : null;
    },
    async byEmail(email) {
      const e = email.trim().toLowerCase();
      const c = (await readStore()).customers.find((x) => x.email.toLowerCase() === e);
      return c ? account(c) : null;
    },
    async create(a) {
      try {
        const id = await mutateStore((d) => {
          const email = a.email.trim().toLowerCase();
          const existing = d.customers.find((c) => c.email.toLowerCase() === email);
          if (existing?.is_blocked) throw new StoreError("We can't open an account with this email. Please contact us.");
          if (existing?.password_hash) throw new StoreError("This email already has an account. Log in, or use “Forgot password”.");
          if (existing) {
            // Ordered as a guest before: the account starts here, those orders show once the email is confirmed
            existing.password_hash = a.password_hash;
            return existing.id;
          }
          const id = randomUUID();
          d.customers.push({ id, full_name: a.full_name, email, phone: a.phone, created_at: new Date().toISOString(), is_blocked: false, notes: null, password_hash: a.password_hash });
          return id;
        });
        return { ok: true, id };
      } catch (e) {
        if (e instanceof StoreError) return { ok: false, error: e.message };
        throw e;
      }
    },
    async markVerified(id) {
      await mutateStore((d) => {
        const c = d.customers.find((x) => x.id === id);
        if (c) c.email_verified_at ??= new Date().toISOString();
      });
    },
    async resetPassword(id, password_hash) {
      await mutateStore((d) => {
        const c = d.customers.find((x) => x.id === id);
        if (!c) return;
        // Whoever opened the account before may not have owned this email: drop what they saved
        if (!c.email_verified_at && c.password_hash) c.addresses = [];
        c.password_hash = password_hash;
        c.email_verified_at ??= new Date().toISOString();
      });
    },
    async saveAddress(customerId, a) {
      return mutateStore((d) => {
        const c = d.customers.find((x) => x.id === customerId);
        if (!c) return { ok: false as const, error: "Please log in again." };
        c.addresses ??= [];
        if (c.addresses.length >= 20) return { ok: false as const, error: "You can save up to 20 addresses." };
        const same = (x: Address) => ([x.full_name, x.phone, x.line1, x.line2, x.city, x.state, x.pincode, x.country].join("|") ===
          [a.full_name, a.phone, a.line1, a.line2, a.city, a.state, a.pincode, a.country].join("|"));
        if (!c.addresses.some(same)) c.addresses.push({ ...a, id: randomUUID(), user_id: customerId, is_default: c.addresses.length === 0 });
        return { ok: true as const };
      });
    },
    async removeAddress(customerId, addressId) {
      await mutateStore((d) => {
        const c = d.customers.find((x) => x.id === customerId);
        if (!c?.addresses) return;
        c.addresses = c.addresses.filter((x) => x.id !== addressId);
        if (c.addresses.length && !c.addresses.some((x) => x.is_default)) c.addresses[0].is_default = true;
      });
    },
    async setDefaultAddress(customerId, addressId) {
      await mutateStore((d) => {
        const c = d.customers.find((x) => x.id === customerId);
        if (!c?.addresses?.some((x) => x.id === addressId)) return;
        for (const x of c.addresses) x.is_default = x.id === addressId;
      });
    },
  },
};
