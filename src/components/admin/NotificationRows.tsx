"use client";
import Link from "next/link";
import { Mail, MessageCircle } from "lucide-react";
import { Badge, type BadgeTone } from "@/components/admin/ui";
import { ResendButton } from "@/components/admin/ResendButton";
import type { NotificationRow } from "./NotificationLog";
import type { NotificationStatus } from "@/lib/notifications/types";

const TONE: Record<NotificationStatus, BadgeTone> = { queued: "warning", sending: "warning", sent: "success", delivered: "success", read: "success", failed: "danger", skipped: "neutral" };
const LABEL: Record<NotificationStatus, string> = { queued: "Waiting", sending: "Sending", sent: "Sent", delivered: "Delivered", read: "Read", failed: "Failed", skipped: "Not sent" };

/** Every message: what, how, to whom, and whether it arrived. */
export function NotificationRows({ rows, showOrder }: { rows: NotificationRow[]; showOrder: boolean }) {
  if (!rows.length) return <p className="text-sm text-muted">No messages yet.</p>;
  return (
    <ul className="divide-y divide-sand/70">
      {rows.map((n) => (
        <li key={n.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3.5 text-sm">
          <div className="flex min-w-0 flex-1 gap-3">
            {n.channel === "email" ? (
              <Mail size={16} strokeWidth={1.4} className="mt-0.5 shrink-0 text-gold" aria-label="Email" />
            ) : (
              <MessageCircle size={16} strokeWidth={1.4} className="mt-0.5 shrink-0 text-gold" aria-label="WhatsApp" />
            )}
            <div className="min-w-0">
              <p>
                {n.title}
                {n.toShop && <span className="text-muted"> · to the shop</span>}
                {showOrder && n.order_id && (
                  <>
                    {" · "}
                    <Link href={`/admin/orders/${n.order_id}`} prefetch={false} className="text-maroon underline underline-offset-4">
                      order
                    </Link>
                  </>
                )}
              </p>
              <p className="text-xs break-all text-muted">
                {n.recipient} · {n.when}
                {n.attempts > 1 ? ` · ${n.attempts} tries` : ""}
              </p>
              {n.error && <p className={`mt-0.5 text-xs break-words ${n.status === "failed" ? "text-sale" : "text-muted"}`}>{n.error}</p>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={TONE[n.status]}>{LABEL[n.status]}</Badge>
            {n.status === "failed" && <ResendButton id={n.id} />}
          </div>
        </li>
      ))}
    </ul>
  );
}
