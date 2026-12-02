/** Every message the shop sends goes through src/lib/notifications/. One row per message (event + channel + person). */
export const NOTIFICATION_EVENTS = {
  signup: "Welcome",
  password_reset: "Password reset",
  order_paid: "Order placed (paid online)",
  order_cod: "Order placed (cash on delivery)",
  cod_confirmed: "COD confirmed",
  payment_failed: "Payment failed",
  shipped: "Shipped",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
  refunded: "Refunded",
  abandoned_cart: "Cart reminder",
  low_stock: "Low stock",
  shop_notice: "Shop alert",
  test: "Test",
} as const;
export type NotificationEvent = keyof typeof NOTIFICATION_EVENTS;
export type Channel = "email" | "whatsapp";
export type Audience = "customer" | "admin";
/** sending = being sent now. delivered / read are reported by WhatsApp. skipped = not sent on purpose (see error). */
export type NotificationStatus = "queued" | "sending" | "sent" | "delivered" | "read" | "failed" | "skipped";

/** What is needed to build the message again at send time. Never links or tokens (they are made when sending). */
export type NotificationData = {
  customerId?: string;
  cartId?: string;
  subject?: string;
  text?: string;
  lines?: string[];
};

export interface Notification {
  id: string;
  /** Unique: the same message is never queued twice. */
  key: string;
  event: NotificationEvent;
  channel: Channel;
  audience: Audience;
  recipient: string;
  order_id: string | null;
  data: NotificationData;
  status: NotificationStatus;
  attempts: number;
  error: string | null;
  provider_id: string | null;
  not_before: string;
  locked_until: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
}

export type NewNotification = Pick<Notification, "key" | "event" | "channel" | "audience" | "recipient"> & {
  order_id?: string | null;
  data?: NotificationData;
  /** Set when it must not be sent; the reason is kept in the log. */
  skip?: string | null;
  not_before?: string;
};

/** A cart kept on the server so a reminder can be sent. Only for signed-in customers and guests who typed a contact. */
export interface SavedCart {
  id: string;
  customer_id: string | null;
  email: string | null;
  phone: string | null;
  whatsapp_consent: boolean;
  items: SavedCartLine[];
  created_at: string;
  updated_at: string;
  reminded_at: string | null;
  /** Ordered, or emptied */
  done_at: string | null;
}
export interface SavedCartLine {
  productId: string;
  quantity: number;
  size?: string;
  colour?: string;
  lengthMetres?: number;
  stitching?: boolean;
  sizing?: import("@/types").Sizing;
}

export type SendResult =
  | { ok: true; id: string | null }
  /** retry: worth trying again (nothing was sent). */
  | { ok: false; error: string; retry: boolean };

export interface NotifyStore {
  /** Adds the messages that aren't there yet (by key); returns how many are new. */
  add(rows: NewNotification[]): Promise<number>;
  /** Takes messages that are due, so no other copy of the app sends them too. */
  claim(limit: number): Promise<Notification[]>;
  /** Messages whose sender stopped half-way (a restart). */
  stale(): Promise<Notification[]>;
  update(id: string, patch: Partial<Pick<Notification, "status" | "error" | "provider_id" | "not_before" | "sent_at" | "attempts">>): Promise<void>;
  get(id: string): Promise<Notification | null>;
  byProviderId(providerId: string): Promise<Notification | null>;
  forOrder(orderId: string): Promise<Notification[]>;
  list(f: { status?: NotificationStatus; page?: number; pageSize?: number }): Promise<{ rows: Notification[]; total: number; page: number; pageSize: number }>;
  /** A failed message goes back in the queue. */
  requeue(id: string): Promise<boolean>;

  saveCart(c: Omit<SavedCart, "created_at" | "updated_at" | "reminded_at" | "done_at">): Promise<void>;
  getCart(id: string): Promise<SavedCart | null>;
  /** Untouched for an hour, with a way to reach the customer, not reminded yet. */
  dueCarts(beforeIso: string, afterIso: string): Promise<SavedCart[]>;
  /** True only for the first caller. Also false when this person was reminded in the last 7 days. */
  markReminded(cart: SavedCart): Promise<boolean>;
  closeCarts(by: { cartId?: string | null; customerId?: string | null; email?: string | null }): Promise<void>;

  /** Addresses that asked for no reminders (email) or no WhatsApp (phone). */
  optOut(address: string): Promise<void>;
  optIn(address: string): Promise<void>;
  isOptedOut(address: string): Promise<boolean>;
  /** Daily tidy-up of old carts. */
  cleanup(): Promise<void>;
}
