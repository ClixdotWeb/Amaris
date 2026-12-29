import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { site } from "@/config/site";
import { formatDate, formatINR } from "@/lib/format";
import { itemOptions } from "./templates/email";
import type { OrderWithItems } from "@/types";
import { salesAt } from "@/lib/admin/orderStatus";
import { paymentRefOf } from "@/lib/paymentRef";

/*
 * The invoice attached to the confirmation email (same figures as /order/invoice). The PDF's built-in fonts only have
 * Latin letters: ₹ is written "Rs." and letters they don't have become "?".
 */
const INK = rgb(0.17, 0.165, 0.17);
const MUTED = rgb(0.48, 0.43, 0.4);
const MAROON = rgb(0.43, 0.12, 0.165);
const SAND = rgb(0.91, 0.86, 0.8);

function safe(s: string, font: PDFFont) {
  const t = s.replace(/₹\s?/g, "Rs. ").replace(/−/g, "-").replace(/\s+/g, " ");
  const known = new Set(font.getCharacterSet());
  return [...t].map((c) => (known.has(c.codePointAt(0)!) ? c : "?")).join("");
}

export async function invoicePdf(o: OrderWithItems): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Invoice ${o.order_number}`);
  pdf.setAuthor(site.name);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const L = 48;
  const R = 547;
  let page = pdf.addPage([595, 842]);
  let y = 790;

  const text = (s: string, x: number, o2: { size?: number; f?: PDFFont; color?: typeof INK; right?: boolean } = {}) => {
    const f = o2.f ?? font;
    const size = o2.size ?? 10;
    const t = safe(s, f);
    page.drawText(t, { x: o2.right ? x - f.widthOfTextAtSize(t, size) : x, y, size, font: f, color: o2.color ?? INK });
  };
  const wrap = (s: string, width: number, size = 10, f = font) => {
    const lines: string[] = [];
    let cur = "";
    for (let w of safe(s, f).split(" ")) {
      // A word wider than the column is cut
      while (f.widthOfTextAtSize(w, size) > width) {
        let n = w.length - 1;
        while (n > 1 && f.widthOfTextAtSize(w.slice(0, n), size) > width) n--;
        if (cur) lines.push(cur);
        cur = "";
        lines.push(w.slice(0, n));
        w = w.slice(n);
      }
      const next = cur ? `${cur} ${w}` : w;
      if (f.widthOfTextAtSize(next, size) > width) {
        lines.push(cur);
        cur = w;
      } else cur = next;
    }
    if (cur) lines.push(cur);
    return lines;
  };
  const rule = () => page.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: 0.7, color: SAND });
  const room = (h: number) => {
    if (y - h > 60) return;
    page = pdf.addPage([595, 842]);
    y = 790;
  };

  try {
    const logo = await pdf.embedPng(await fs.readFile(path.join(/*turbopackIgnore: true*/ process.cwd(), "public", "Assets", "logo-dark.png")));
    const h = 64;
    page.drawImage(logo, { x: L, y: y - 46, width: (logo.width / logo.height) * h, height: h });
  } catch {
    text(site.name, L, { size: 18, f: bold, color: MAROON });
  }
  text("Tax Invoice", R, { size: 20, f: bold, color: MAROON, right: true });
  y -= 20;
  for (const [l, v] of [["Invoice no.", o.order_number], ["Date", formatDate(salesAt(o))], ["Payment", o.payment_method === "cod" ? "Cash on delivery" : (paymentRefOf(o) ? `Online (${paymentRefOf(o)})` : "Online")]]) {
    text(`${l}: ${v}`, R, { right: true, color: MUTED });
    y -= 14;
  }
  y -= 16;
  text(site.name, L, { f: bold });
  y -= 14;
  for (const s of [[...site.address.lines, site.address.state].join(", "), `GSTIN: ${site.gstin}`, `${site.phones[0]} | ${site.emails[0]}`])
    for (const l of wrap(s, R - L)) {
      text(l, L, { color: MUTED, size: 9 });
      y -= 12;
    }
  y -= 14;
  const a = o.shipping_address;
  text("Bill / ship to", L, { f: bold });
  y -= 14;
  for (const s of [a.full_name, [a.line1, a.line2].filter(Boolean).join(", "), `${a.city}, ${a.state} ${a.pincode}, ${a.country}`, a.phone])
    for (const l of wrap(s, R - L)) {
      text(l, L, { size: 9.5 });
      y -= 13;
    }
  y -= 10;

  text("Item", L, { f: bold, size: 9 });
  text("Qty", 345, { f: bold, size: 9, right: true });
  text("Rate", 415, { f: bold, size: 9, right: true });
  text("Stitching", 480, { f: bold, size: 9, right: true });
  text("Amount", R, { f: bold, size: 9, right: true });
  y -= 7;
  rule();
  y -= 15;
  for (const i of o.items) {
    const names = wrap(i.product_name, 255);
    const opts = itemOptions(i) ? wrap(itemOptions(i), 255, 8.5) : [];
    room((names.length + opts.length) * 13 + 10);
    text(i.product_type === "running_material" ? `${i.length_metres} m${i.quantity > 1 ? ` x ${i.quantity}` : ""}` : String(i.quantity), 345, { right: true, size: 9.5 });
    text(formatINR(i.unit_price), 415, { right: true, size: 9.5 });
    text(i.stitching ? formatINR(i.stitching_charge * i.quantity) : "-", 480, { right: true, size: 9.5 });
    text(formatINR(i.line_total), R, { right: true, size: 9.5 });
    for (const l of names) {
      text(l, L, { size: 9.5 });
      y -= 13;
    }
    for (const l of opts) {
      text(l, L, { size: 8.5, color: MUTED });
      y -= 12;
    }
    y += 4;
    rule();
    y -= 15;
  }

  room(120);
  const totals: [string, string][] = [
    ["Subtotal", formatINR(o.subtotal + o.stitching_total)],
    ...((o.discount ?? 0) > 0 ? ([[`Discount${o.coupon_code ? ` (${o.coupon_code})` : ""}`, `-${formatINR(o.discount!)}`]] as [string, string][]) : []),
    ["Shipping", formatINR(o.shipping_fee)],
    ...((o.cod_fee ?? 0) > 0 ? ([["Cash on delivery charge", formatINR(o.cod_fee!)]] as [string, string][]) : []),
  ];
  for (const [l, v] of totals) {
    text(l, 480, { right: true, color: MUTED });
    text(v, R, { right: true });
    y -= 15;
  }
  y -= 3;
  text("Total", 480, { right: true, f: bold, size: 12 });
  text(formatINR(o.total), R, { right: true, f: bold, size: 12, color: MAROON });
  y -= 40;
  text(site.footerLine, L, { size: 8.5, color: MUTED });
  return pdf.save();
}
