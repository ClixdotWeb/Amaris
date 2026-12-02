import { NotificationRows } from "./NotificationRows";
import { NOTIFICATION_EVENTS, type Notification } from "@/lib/notifications/types";

export type NotificationRow = Pick<Notification, "id" | "channel" | "recipient" | "order_id" | "status" | "attempts" | "error"> & { title: string; when: string; toShop: boolean };

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** The message log. Dates are written here on the server; the list is one client component, so refreshing a long list stays reliable. */
export function NotificationLog({ rows, showOrder = false }: { rows: Notification[]; showOrder?: boolean }) {
  return (
    <NotificationRows
      showOrder={showOrder}
      rows={rows.map((n) => ({
        id: n.id,
        channel: n.channel,
        recipient: n.recipient,
        order_id: n.order_id,
        status: n.status,
        attempts: n.attempts,
        error: n.error,
        title: NOTIFICATION_EVENTS[n.event] ?? n.event,
        when: when(n.sent_at ?? n.created_at),
        toShop: n.audience === "admin",
      }))}
    />
  );
}
