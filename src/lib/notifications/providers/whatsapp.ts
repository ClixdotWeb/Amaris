import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { whatsappConfig } from "../config";
import type { SendResult } from "../types";
import type { WhatsAppMessage } from "../templates/whatsapp";

/** Meta WhatsApp Cloud API. Another provider (AiSensy, Interakt…) would be another file with this one function. */
export async function sendWhatsApp(to: string, m: WhatsAppMessage): Promise<SendResult> {
  const c = whatsappConfig();
  const body =
    m.kind === "text"
      ? { messaging_product: "whatsapp", recipient_type: "individual", to: to.replace("+", ""), type: "text", text: { body: m.text, preview_url: false } }
      : {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: to.replace("+", ""),
          type: "template",
          template: {
            name: m.template,
            language: { code: c.language },
            components: [
              ...(m.params.length ? [{ type: "body", parameters: m.params.map((text) => ({ type: "text", text })) }] : []),
              ...(m.buttons ?? []).map((payload, index) => ({ type: "button", sub_type: "quick_reply", index: String(index), parameters: [{ type: "payload", payload }] })),
            ],
          },
        };
  try {
    const res = await fetch(`https://graph.facebook.com/${c.version}/${c.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const out = (await res.json().catch(() => null)) as { messages?: { id: string }[]; error?: { code?: number; message?: string; error_data?: { details?: string } } } | null;
    if (res.ok) return { ok: true, id: out?.messages?.[0]?.id ?? null };
    const code = out?.error?.code ?? 0;
    // Too busy, or a temporary fault at Meta; anything else (bad number, template not approved, expired token) won't fix itself
    const temporary = [1, 2, 4, 80007, 130429, 131000, 131016, 131056, 133004].includes(code) || res.status === 429;
    return { ok: false, error: `WhatsApp ${code || res.status}: ${out?.error?.error_data?.details ?? out?.error?.message ?? "error"}`.slice(0, 500), retry: temporary };
  } catch (e) {
    // No connection at all: try again. A timeout may have gone through, and WhatsApp can't tell copies apart, so it isn't repeated.
    const cause = (e as { cause?: { code?: string } }).cause?.code ?? "";
    const noConnection = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(cause);
    return { ok: false, error: `WhatsApp: ${e instanceof Error ? e.message : "no connection"}${noConnection ? "" : " (it may have been sent)"}`.slice(0, 500), retry: noConnection };
  }
}

/** X-Hub-Signature-256 on webhooks: HMAC of the raw body with the Meta app secret. */
export function verifyMetaSignature(rawBody: string, header: string | null) {
  const secret = whatsappConfig().appSecret;
  if (!secret || !header?.startsWith("sha256=")) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(createHmac("sha256", secret).update(rawBody).digest("hex"));
  return a.length === b.length && timingSafeEqual(a, b);
}
