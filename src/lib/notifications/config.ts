import "server-only";
import type { Channel } from "./types";

/* All keys come from the environment (Coolify). Read when used, so a change needs a restart but never a rebuild. */
const env = (k: string) => (process.env[k] ?? "").trim();
const off = (v: string) => /^(false|0|off|no)$/i.test(v);
const on = (v: string) => /^(true|1|on|yes)$/i.test(v);

export type EmailProvider = "smtp" | "resend";
/** EMAIL_PROVIDER, or whichever is filled in (SMTP first). */
export function emailProvider(): EmailProvider | null {
  const want = env("EMAIL_PROVIDER").toLowerCase();
  const smtp = !!env("SMTP_HOST");
  const resend = !!env("RESEND_API_KEY");
  if (want === "smtp") return smtp ? "smtp" : null;
  if (want === "resend") return resend ? "resend" : null;
  return smtp ? "smtp" : resend ? "resend" : null;
}

/** Why this channel can't send right now, or null when it can. EMAIL_ENABLED is on unless "false"; WhatsApp must be switched on. */
export function channelProblem(c: Channel): string | null {
  if (c === "email") {
    if (off(env("EMAIL_ENABLED"))) return "Email is switched off (EMAIL_ENABLED).";
    if (!emailProvider()) return "Email is not set up (RESEND_API_KEY or SMTP_HOST).";
    if (!env("EMAIL_FROM")) return "Email is not set up (EMAIL_FROM).";
    return null;
  }
  if (!on(env("WHATSAPP_ENABLED"))) return "WhatsApp is switched off (WHATSAPP_ENABLED).";
  if (!env("WHATSAPP_TOKEN") || !env("WHATSAPP_PHONE_NUMBER_ID")) return "WhatsApp is not set up (WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID).";
  return null;
}
export const emailReady = () => channelProblem("email") === null;
export const whatsappReady = () => channelProblem("whatsapp") === null;

export const whatsappConfig = () => ({
  token: env("WHATSAPP_TOKEN"),
  phoneNumberId: env("WHATSAPP_PHONE_NUMBER_ID"),
  appSecret: env("WHATSAPP_APP_SECRET"),
  verifyToken: env("WHATSAPP_VERIFY_TOKEN"),
  version: env("WHATSAPP_API_VERSION") || "v25.0",
  language: env("WHATSAPP_TEMPLATE_LANGUAGE") || "en",
});
