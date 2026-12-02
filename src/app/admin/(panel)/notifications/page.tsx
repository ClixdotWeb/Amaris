import { requireAdmin } from "@/lib/admin/guard";
import { getSettings } from "@/lib/data/settings";
import { Badge, Card, FilterPills, PageHeader, Section } from "@/components/admin/ui";
import { NotificationLog } from "@/components/admin/NotificationLog";
import { Pagination } from "@/components/admin/Pagination";
import { channelProblem, emailProvider } from "@/lib/notifications/config";
import { lowStockThreshold } from "@/lib/notifications/plan";
import { notifyStore } from "@/lib/notifications/store";
import type { NotificationStatus } from "@/lib/notifications/types";
import { NotificationSettingsForm, TestButton } from "./NotificationForms";

export const metadata = { title: "Notifications" };

const FILTERS: { status?: NotificationStatus; label: string }[] = [
  { label: "All" },
  { status: "failed", label: "Failed" },
  { status: "queued", label: "Waiting" },
  { status: "sent", label: "Sent" },
  { status: "skipped", label: "Not sent" },
];

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<{ status?: string; page?: string }> }) {
  await requireAdmin("/admin/notifications");
  const sp = await searchParams;
  const status = FILTERS.find((f) => f.status && f.status === sp.status)?.status;
  const [s, log] = await Promise.all([getSettings(), notifyStore.list({ status, page: Math.min(10_000, Number(sp.page) || 1) })]);
  const emailProblem = channelProblem("email");
  const waProblem = channelProblem("whatsapp");
  return (
    <>
      <PageHeader eyebrow="Settings" title="Notifications" description="Email and WhatsApp messages to customers and to the shop. Keys are set in Coolify, not here." />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Email" actions={emailProblem ? <Badge tone="warning">Off</Badge> : <Badge tone="success">On</Badge>}>
          <p className="mb-4 text-sm text-muted">{emailProblem ?? `Sent by ${emailProvider() === "smtp" ? "SMTP" : "Resend"}.`}</p>
          <TestButton channel="email" label="Send test email" />
        </Card>
        <Card title="WhatsApp" actions={waProblem ? <Badge tone="warning">Off</Badge> : <Badge tone="success">On</Badge>}>
          <p className="mb-4 text-sm text-muted">{waProblem ?? "Sent by Meta WhatsApp Cloud API."}</p>
          <TestButton channel="whatsapp" label="Send test WhatsApp" />
        </Card>
      </div>

      <NotificationSettingsForm key={JSON.stringify([s.admin_email, s.admin_whatsapp, s.low_stock_threshold])} email={s.admin_email ?? ""} emailDefault={process.env.ADMIN_NOTIFY_EMAIL ?? ""} whatsapp={s.admin_whatsapp ?? ""} lowStock={lowStockThreshold(s)} />

      <Section
        title="Messages"
        description="Newest first. “Not sent” means there was a reason not to send it."
        toolbar={<FilterPills items={FILTERS.map((f) => ({ label: f.label, href: f.status ? `/admin/notifications?status=${f.status}` : "/admin/notifications", active: status === f.status }))} />}
        footer={<Pagination page={log.page} pageSize={log.pageSize} total={log.total} basePath="/admin/notifications" params={{ status }} />}
      >
        <div className="px-3">
          <NotificationLog rows={log.rows} showOrder />
        </div>
      </Section>
    </>
  );
}
