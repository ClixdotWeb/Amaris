import "server-only";
import { site } from "@/config/site";
import { cloudImage } from "@/lib/images";
import { formatINR } from "@/lib/format";
import { describeSizing } from "@/lib/pricing";
import type { OrderItem, OrderWithItems } from "@/types";

/** Email bodies: simple tables and inline styles (what mail apps understand), with a plain-text copy of each. */
export type EmailContent = { subject: string; html: string; text: string };

const C = { ivory: "#fbf7f1", cream: "#f4ece0", sand: "#e8dccb", ink: "#2b2a2c", muted: "#7a6d66", maroon: "#6e1f2a", gold: "#b07a5c" };
const FONT = "Georgia,'Times New Roman',serif";
const SANS = "'Jost',Helvetica,Arial,sans-serif";
// Mail apps need PNG (no webp)
const LOGO = cloudImage("/Assets/logo-dark.png", 260).replace("f_auto", "f_png");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** One line, safe in a subject. */
const line = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 180);

type Block = { html: string; text: string };
export const p = (s: string): Block => ({ html: `<p style="margin:0 0 16px;font:16px/1.6 ${SANS};color:${C.ink}">${esc(s).replace(/\n/g, "<br>")}</p>`, text: s });
export const small = (s: string): Block => ({ html: `<p style="margin:0 0 14px;font:13px/1.6 ${SANS};color:${C.muted}">${esc(s)}</p>`, text: s });
export const button = (label: string, url: string): Block => ({
  html: `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="background:${C.maroon};border-radius:3px"><a href="${esc(url)}" style="display:inline-block;padding:14px 28px;font:14px ${SANS};letter-spacing:.06em;color:#ffffff;text-decoration:none">${esc(label)}</a></td></tr></table>`,
  text: `${label}: ${url}`,
});
export const links = (rows: { label: string; url: string }[]): Block => ({
  html: `<ul style="margin:0 0 20px;padding-left:20px;font:15px/1.8 ${SANS};color:${C.ink}">${rows.map((r) => `<li><a href="${esc(r.url)}" style="color:${C.maroon}">${esc(r.label)}</a></li>`).join("")}</ul>`,
  text: rows.map((r) => `- ${r.label}: ${r.url}`).join("\n"),
});
export const list = (rows: string[]): Block => ({
  html: `<ul style="margin:0 0 20px;padding-left:20px;font:15px/1.7 ${SANS};color:${C.ink}">${rows.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>`,
  text: rows.map((r) => `- ${r}`).join("\n"),
});

export function itemOptions(i: OrderItem) {
  return [i.colour, i.size && `Size ${i.size}`, i.length_metres && `${i.length_metres} m`, i.stitching && `Stitching ${formatINR(i.stitching_charge)}`, describeSizing(i.sizing)].filter(Boolean).join(" · ");
}

/** Items, totals, address and payment of an order. */
export function orderBlock(o: OrderWithItems): Block {
  const td = `padding:10px 0;border-bottom:1px solid ${C.sand};font:15px/1.5 ${SANS};color:${C.ink};vertical-align:top`;
  const totals: [string, string][] = [
    ["Items", formatINR(o.subtotal)],
    ...(o.stitching_total ? ([["Stitching", formatINR(o.stitching_total)]] as [string, string][]) : []),
    ...(o.discount ? ([[`Discount${o.coupon_code ? ` (${o.coupon_code})` : ""}`, `−${formatINR(o.discount)}`]] as [string, string][]) : []),
    ["Shipping", o.shipping_fee ? formatINR(o.shipping_fee) : "Free"],
    ...(o.cod_fee ? ([["Cash on delivery charge", formatINR(o.cod_fee)]] as [string, string][]) : []),
  ];
  const unpaid = o.status === "pending_payment";
  const totalLabel = o.payment_method === "cod" ? "To pay on delivery" : unpaid ? "To pay" : "Total paid";
  const a = o.shipping_address;
  const address = [a.full_name, a.line1, a.line2, `${a.city}, ${a.state} ${a.pincode}`, a.country === "IN" ? "India" : a.country, a.phone].filter((x): x is string => !!x);
  const row = (l: string, v: string) => `<tr><td style="padding:4px 0;font:14px ${SANS};color:${C.muted}">${esc(l)}</td><td align="right" style="padding:4px 0;font:14px ${SANS};color:${C.ink}">${esc(v)}</td></tr>`;
  return {
    html: `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 20px;border-top:1px solid ${C.sand}">
<tr><td colspan="2" style="padding:14px 0 4px;font:13px ${SANS};letter-spacing:.12em;color:${C.gold}">ORDER ${esc(o.order_number)}</td></tr>
${o.items.map((i) => `<tr><td style="${td}">${esc(i.product_name)} × ${i.quantity}${itemOptions(i) ? `<br><span style="font-size:13px;color:${C.muted}">${esc(itemOptions(i))}</span>` : ""}<br><span style="font-size:13px;color:${C.muted}">${i.dispatch_type === "made_to_order" ? "Dispatched in 45–60 days" : "Dispatched within 48 hours"}</span></td><td align="right" style="${td};white-space:nowrap">${formatINR(i.line_total)}</td></tr>`).join("\n")}
<tr><td colspan="2" style="height:8px"></td></tr>
${totals.map(([l, v]) => row(l, v)).join("")}
<tr><td style="padding:10px 0;font:18px ${FONT};color:${C.ink}">${totalLabel}</td><td align="right" style="padding:10px 0;font:bold 18px ${SANS};color:${C.maroon}">${formatINR(o.total)}</td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;background:${C.cream}"><tr><td style="padding:16px;font:14px/1.6 ${SANS};color:${C.ink}"><strong>Deliver to</strong><br>${address.map(esc).join("<br>")}</td></tr></table>`,
    text: [
      `Order ${o.order_number}`,
      ...o.items.map((i) => `- ${i.product_name} × ${i.quantity}${itemOptions(i) ? ` (${itemOptions(i)})` : ""}: ${formatINR(i.line_total)}`),
      "",
      ...totals.map(([l, v]) => `${l}: ${v}`),
      `${totalLabel}: ${formatINR(o.total)}`,
      "",
      "Deliver to:",
      ...address,
    ].join("\n"),
  };
}

/** The whole email: logo, heading, blocks, support contact. */
export function email(subject: string, heading: string, blocks: (Block | null)[], preheader = ""): EmailContent {
  const parts = blocks.filter((b): b is Block => !!b);
  const support = `${site.phones[0]} · ${site.emails[0]} · ${site.hours}`;
  const address = [...site.address.lines, site.address.state].join(", ");
  return {
    subject: line(subject),
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(line(subject))}</title></head>
<body style="margin:0;padding:0;background:${C.ivory}">
<div style="display:none;max-height:0;overflow:hidden">${esc(preheader || heading)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.ivory}"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid ${C.sand}">
<tr><td align="center" style="padding:28px 24px 12px"><a href="${esc(site.url)}"><img src="${esc(LOGO)}" width="120" alt="${esc(site.name)}" style="display:block;width:120px;height:auto;border:0;font:22px ${FONT};color:${C.maroon}"></a></td></tr>
<tr><td style="padding:8px 28px 12px"><h1 style="margin:0 0 18px;font:normal 28px/1.25 ${FONT};color:${C.maroon}">${esc(heading)}</h1>
${parts.map((b) => b.html).join("\n")}
</td></tr>
<tr><td style="padding:20px 28px;border-top:1px solid ${C.sand};font:13px/1.7 ${SANS};color:${C.muted}">Need help? Call or WhatsApp <a href="tel:${site.phones[0].replace(/\s/g, "")}" style="color:${C.maroon}">${site.phones[0]}</a> or write to <a href="mailto:${site.emails[0]}" style="color:${C.maroon}">${site.emails[0]}</a> (${site.hours}).<br>${esc(site.name)}, ${esc(address)}<br>GSTIN ${site.gstin}</td></tr>
</table></td></tr></table></body></html>`,
    text: [heading, "", ...parts.flatMap((b) => [b.text, ""]), "--", `${site.name} · ${support}`, address, `GSTIN ${site.gstin}`].join("\n"),
  };
}
