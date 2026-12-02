import "server-only";
import { createTransport, type Transporter } from "nodemailer";
import { emailProvider } from "../config";
import type { SendResult } from "../types";

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; content: Uint8Array; contentType: string }[];
  /** The same for every try, so a message is never delivered twice (Resend). */
  idempotencyKey: string;
}

let smtp: { key: string; t: Transporter } | null = null;
function smtpTransport() {
  const port = Number(process.env.SMTP_PORT) || 587;
  const secure = process.env.SMTP_SECURE ? /^(true|1)$/i.test(process.env.SMTP_SECURE) : port === 465;
  const key = [process.env.SMTP_HOST, port, secure, process.env.SMTP_USER, process.env.SMTP_PASS].join("|");
  if (smtp?.key !== key)
    smtp = {
      key,
      t: createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure,
        // Never sends the password over an unencrypted connection
        requireTLS: !secure,
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      }),
    };
  return smtp.t;
}

async function viaSmtp(m: EmailMessage): Promise<SendResult> {
  try {
    const r = await smtpTransport().sendMail({
      from: process.env.EMAIL_FROM,
      to: m.to,
      subject: m.subject,
      html: m.html,
      text: m.text,
      replyTo: m.replyTo,
      headers: m.headers,
      attachments: m.attachments?.map((a) => ({ filename: a.filename, content: Buffer.from(a.content), contentType: a.contentType })),
      messageId: `<${m.idempotencyKey}@${(process.env.EMAIL_FROM ?? "").match(/@([\w.-]+)/)?.[1] ?? "localhost"}>`,
    });
    return { ok: true, id: r.messageId ?? null };
  } catch (e) {
    const err = e as Error & { code?: string; responseCode?: number; command?: string };
    // 4xx answers and failed connections are temporary. A broken connection after the message was handed over may have
    // been delivered, so it isn't tried again by itself (the dashboard has "Send again").
    const refused = !!err.responseCode;
    const beforeSending = ["EDNS", "ETLS"].includes(err.code ?? "") || err.command === "CONN";
    const retry = refused ? err.responseCode! >= 400 && err.responseCode! < 500 : beforeSending;
    return { ok: false, error: `SMTP: ${err.message}`.slice(0, 500), retry };
  }
}

async function viaResend(m: EmailMessage): Promise<SendResult> {
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": m.idempotencyKey },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: [m.to],
        subject: m.subject,
        html: m.html,
        text: m.text,
        reply_to: m.replyTo,
        headers: m.headers,
        attachments: m.attachments?.map((a) => ({ filename: a.filename, content: Buffer.from(a.content).toString("base64"), content_type: a.contentType })),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => null)) as { id?: string; message?: string; name?: string } | null;
    if (res.ok) return { ok: true, id: body?.id ?? null };
    return { ok: false, error: `Resend ${res.status}: ${body?.message ?? body?.name ?? "error"}`.slice(0, 500), retry: res.status === 429 || res.status === 408 || res.status >= 500 };
  } catch (e) {
    // Safe to try again: the idempotency key stops a second copy
    return { ok: false, error: `Resend: ${e instanceof Error ? e.message : "no connection"}`.slice(0, 500), retry: true };
  }
}

export const sendEmail = (m: EmailMessage): Promise<SendResult> => (emailProvider() === "smtp" ? viaSmtp(m) : viaResend(m));
/** Can a message whose sending was interrupted be tried again without a second copy? */
export const emailRetrySafe = () => emailProvider() === "resend";
