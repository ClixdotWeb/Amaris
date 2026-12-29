import { requireAdmin } from "@/lib/admin/guard";
import { TO_DISPATCH_STATUSES } from "@/lib/admin/orderStatus";
import { db } from "@/lib/db";
import { AdminFrame } from "@/components/admin/AdminFrame";
import { ToastProvider } from "@/components/admin/Toaster";
import { adminLogout } from "../login/actions";
import { cashfreeConfig } from "@/lib/cashfree";

export const metadata = { title: { default: "Admin", template: "%s · Admin" }, robots: { index: false } };

/** Every page under /admin except /admin/login. Middleware checks the session too; this is the check that counts. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin();
  const [account, toDispatch, reviews] = await Promise.all([
    db.admins.findByEmail(admin.email),
    db.orders.countByStatus(TO_DISPATCH_STATUSES),
    db.reviews.counts(),
  ]);
  const cashfree = cashfreeConfig();
  return (
    <ToastProvider>
      <AdminFrame admin={{ email: admin.email, name: account?.full_name ?? admin.email }} counts={{ toDispatch, pendingReviews: reviews.pending }} logout={adminLogout}>
        {cashfree.ok && cashfree.env === "sandbox" && (
          <div role="alert" className="mb-6 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <strong>Cashfree is in SANDBOX (test) mode.</strong> Online payments here are tests: no real money is taken. Orders paid this way are
            marked <strong>TEST</strong>; don&apos;t dispatch them. Set the production keys and <code>CASHFREE_ENV=production</code> in Coolify before going live.
          </div>
        )}
        {children}
      </AdminFrame>
    </ToastProvider>
  );
}
