import { notFound } from "next/navigation";
import { getOrder } from "@/lib/data/orders";
import { site } from "@/config/site";
import { formatDate, formatINR } from "@/lib/format";
import { PrintButton } from "@/components/account/PrintButton";
import { salesAt } from "@/lib/admin/orderStatus";
import { paymentRefOf } from "@/lib/paymentRef";

export const metadata = { title: "Invoice", robots: { index: false }, referrer: "no-referrer" as const };

/**
 * Printable invoice with GSTIN (brief §8). Customers "download" it with Print → Save as PDF.
 * TODO: confirm with the client's accountant whether prices are GST-inclusive and which
 * HSN codes / tax rates to show, then add the tax breakup (CGST+SGST for Kerala, IGST otherwise).
 */
export default async function InvoicePage({
  params,
  searchParams,
}: {
  params: Promise<{ orderId: string }>;
  searchParams: Promise<{ key?: string }>;
}) {
  const order = await getOrder((await params).orderId, (await searchParams).key);
  if (!order || order.status === "pending_payment") notFound();
  const a = order.shipping_address;

  return (
    <article>
      <PrintButton />
      <header>
        <h1>Tax Invoice</h1>
        <p>{site.name}</p>
        <address>
          {site.address.lines.join(", ")}, {site.address.state}
        </address>
        <p>GSTIN: {site.gstin}</p>
        <p>{site.phones[0]} · {site.emails[0]}</p>
      </header>

      <dl>
        <dt>Invoice no.</dt>
        <dd>{order.order_number}</dd>
        <dt>Date</dt>
        <dd>{formatDate(salesAt(order))}</dd>
        <dt>Payment</dt>
        <dd>{order.payment_method === "cod" ? "Cash on delivery" : `Online (${paymentRefOf(order) ?? "—"})`}</dd>
      </dl>

      <section>
        <h2>Bill / ship to</h2>
        <address>
          {a.full_name}, {a.line1}
          {a.line2 && `, ${a.line2}`}, {a.city}, {a.state} {a.pincode}, {a.country} · {a.phone}
        </address>
      </section>

      <table>
        <thead>
          <tr>
            <th>Item</th>
            <th>Qty</th>
            <th>Rate</th>
            <th>Stitching</th>
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          {order.items.map((i) => (
            <tr key={i.id}>
              <td>
                {i.product_name}
                {i.colour && ` (${i.colour})`}
                {i.size && ` (${i.size})`}
              </td>
              <td>{i.product_type === "running_material" ? `${i.length_metres} m${i.quantity > 1 ? ` × ${i.quantity}` : ""}` : i.quantity}</td>
              <td>{formatINR(i.unit_price)}</td>
              <td>{i.stitching ? formatINR(i.stitching_charge * i.quantity) : "—"}</td>
              <td>{formatINR(i.line_total)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><td colSpan={4}>Subtotal</td><td>{formatINR(order.subtotal + order.stitching_total)}</td></tr>
          {(order.discount ?? 0) > 0 && (
            <tr><td colSpan={4}>Discount{order.coupon_code ? ` (${order.coupon_code})` : ""}</td><td>−{formatINR(order.discount!)}</td></tr>
          )}
          <tr><td colSpan={4}>Shipping</td><td>{formatINR(order.shipping_fee)}</td></tr>
          {(order.cod_fee ?? 0) > 0 && (
            <tr><td colSpan={4}>Cash on delivery charge</td><td>{formatINR(order.cod_fee!)}</td></tr>
          )}
          <tr><td colSpan={4}>Total</td><td>{formatINR(order.total)}</td></tr>
        </tfoot>
      </table>

      <p>{site.footerLine}</p>
    </article>
  );
}
