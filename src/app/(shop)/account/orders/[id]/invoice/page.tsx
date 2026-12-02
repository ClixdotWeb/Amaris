import { redirect } from "next/navigation";

/** The invoice moved (guests can open theirs too); old links keep working. */
export default async function OldInvoicePage({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/order/invoice/${encodeURIComponent((await params).id)}`);
}
