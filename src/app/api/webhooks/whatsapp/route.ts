import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { whatsappConfig } from "@/lib/notifications/config";
import { handleWebhook, type WebhookBody } from "@/lib/notifications/inbound";
import { verifyMetaSignature } from "@/lib/notifications/providers/whatsapp";
import { report } from "@/lib/monitoring";

export const dynamic = "force-dynamic";

/** Meta checks the address once when it is saved: it sends our verify token and wants the challenge back. */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const want = Buffer.from(whatsappConfig().verifyToken);
  const got = Buffer.from(p.get("hub.verify_token") ?? "");
  if (p.get("hub.mode") === "subscribe" && want.length > 0 && want.length === got.length && timingSafeEqual(want, got))
    return new NextResponse(p.get("hub.challenge") ?? "", { headers: { "Content-Type": "text/plain" } });
  return new NextResponse("Forbidden", { status: 403 });
}

/** Delivery reports and replies. Only Meta can sign with the app secret. An error (500) makes Meta send it again. */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"))) {
    void report("warning", "WhatsApp webhook with a bad signature (wrong WHATSAPP_APP_SECRET, or not from Meta)");
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  let body: WebhookBody;
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  await handleWebhook(body, whatsappConfig().phoneNumberId);
  return NextResponse.json({ ok: true });
}
