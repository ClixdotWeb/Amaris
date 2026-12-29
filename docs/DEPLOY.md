# Deploying on Coolify

The app runs from the `Dockerfile` (Node 22, port 3000) with a Postgres database on the same server. It must be a
separate Coolify resource with its own database; don't reuse another site's database.

## 1. Database
1. Coolify → project → **New → Database → PostgreSQL 16+**. Name it e.g. `amaris-db`. Keep it private (no public port).
2. Start it and copy the **internal** connection URL.
3. Database → **Backups**: daily, keep 14, and add S3 storage so a copy is off the server. Run one now and check it succeeds.

Tables are made by the app at first start (`src/lib/db/pg/store.ts`); there are no migrations to run. A new database
holds categories, settings, the size chart and home page text. It never holds sample orders or customers.

## 2. Application
1. **New → Application** → the GitHub repository, branch to deploy.
2. Build Pack **Dockerfile**; Ports Exposes **3000**; Health check path **/api/health**.
3. Domain `https://your-domain.com` (Coolify makes the certificate). Point the DNS A record at the server first.
4. No persistent volume is needed: data is in Postgres, photos are on Cloudinary.
5. Keep **one** running copy: rate limits are kept in memory.

### Environment variables
| Name | Value |
|---|---|
| `NEXT_PUBLIC_SITE_URL` | `https://your-domain.com` (no slash at the end). **Build variable** |
| `DATABASE_URL` | internal URL from step 1. Runtime only |
| `SEED_CATALOG` | Read once, on the empty database. `off`, `draft` (the 10 starting products hidden, stock 0) or `published` (live with **placeholder** prices and stock: 10 pieces, 5 per size). Check prices first |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | first dashboard login (10+ characters). Remove `ADMIN_PASSWORD` after the first sign-in |
| `ADMIN_SESSION_SECRET` | 32+ random characters. Changing it signs everyone out and ends old invoice links |
| `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY` | Cashfree → Developers → API Keys. Sandbox keys first, then production keys |
| `CASHFREE_ENV` | `sandbox` while testing, `production` live. Anything else = online payment off |
| `EMAIL_ENABLED` | `true` (`false` = no emails at all) |
| `EMAIL_PROVIDER` | `resend` or `smtp` |
| `RESEND_API_KEY` | with Resend |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | with SMTP instead of Resend (port 587, or 465 for SSL) |
| `EMAIL_FROM` | `Amaris Boutique <orders@your-domain.com>`, on the verified domain |
| `ADMIN_NOTIFY_EMAIL` | shop alerts, until an address is saved in Admin → Notifications |
| `WHATSAPP_ENABLED` | `false` until the templates are approved, then `true` |
| `WHATSAPP_TOKEN` | permanent System User token |
| `WHATSAPP_PHONE_NUMBER_ID` | Meta → WhatsApp → API Setup |
| `WHATSAPP_APP_SECRET` | Meta app → Settings → Basic |
| `WHATSAPP_VERIFY_TOKEN` | any long random text, the same as typed in Meta's webhook page |
| `WHATSAPP_TEMPLATE_LANGUAGE`, `WHATSAPP_API_VERSION` | `en`, `v25.0` |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | photo uploads |
| `CLOUDINARY_UPLOAD_FOLDER` | `amaris/products` |
| `TRUSTED_PROXIES` | `1`; `2` with Cloudflare's proxy in front |

Only the `NEXT_PUBLIC_…` values are build variables. Keep every secret runtime-only.

### Cashfree
Developers → Webhooks → Add Webhook Endpoint: `https://your-domain.com/api/webhooks/cashfree`, events **Success Payment**,
**Failed Payment** and **User Dropped Payment**. Signed with the secret key (no separate webhook secret). Sandbox and
production have separate keys and webhooks. Unpaid orders are also re-checked with Cashfree every 5 minutes, so a missed
webhook doesn't lose a payment. Live mode also needs the domain whitelisted (Developers → Whitelisting).

### Email (Resend)
1. Resend → Domains → **Add domain**. Copy the records it shows into the domain's DNS. **Use Resend's own values**; usually:

| Type | Name | Value |
|---|---|---|
| TXT (DKIM) | `resend._domainkey` | the long `p=…` key shown by Resend |
| TXT (SPF) | `send` | `v=spf1 include:amazonses.com ~all` |
| MX | `send` | the `feedback-smtp.….amazonses.com` host shown by Resend, priority 10 |
| TXT (DMARC) | `_dmarc` | `v=DMARC1; p=none; rua=mailto:amarisbymarias@gmail.com` |

Newer domains may be given CNAME records instead. On Cloudflare set them to "DNS only". Wait until Resend says **Verified**.

2. Create an API key (Sending access), set the variables, restart.

### WhatsApp (Meta Cloud API)
1. business.facebook.com: verify the business. developers.facebook.com: create a Business app, add **WhatsApp**.
2. Add a phone number. Unless Meta offers coexistence, a number registered here stops working in the WhatsApp app, so use
   a **new number**, not the shop's own.
3. Business settings → System users → add one, give it the app and the WhatsApp account, create a **permanent token**
   with `whatsapp_business_messaging` and `whatsapp_business_management`.
4. Submit the texts in `docs/WHATSAPP_TEMPLATES.md`. Add a payment method for message charges.
5. WhatsApp → Configuration → Webhook: `https://your-domain.com/api/webhooks/whatsapp`, the verify token, subscribe to **messages**.
6. When all templates are approved: `WHATSAPP_ENABLED=true`, restart, Admin → Notifications → **Send test WhatsApp**.

## 3. Before going live
1. Commit, push, deploy. `https://your-domain.com/api/health` must say `{"status":"ok"}`.
2. Sign in at `/admin`, check **Settings** (shipping, stitching charge, COD) and the products' prices and stock.
3. Run the smoke tests with Cashfree **sandbox** keys.
4. Switch to live keys (and live webhook), restart, and place one small real order if the shop agrees.

### Smoke tests
1. Home, a category, a product and search open over https, on a phone too.
2. `/product/does-not-exist` shows "Page not found".
3. Add a product in the dashboard with a photo; it shows in the shop; the photo is still there after a redeploy.
4. Edit a price; the shop shows it at once.
5. Set stock 1; buy it; it shows "Out of stock".
6. Size with its own price: the page and the order both use it.
7. Cart: add, change, remove, refresh.
8. Guest order with a Cashfree **sandbox** payment → confirmation, email, order in the dashboard.
9. Failed test payment → order stays "Awaiting payment", no stock taken.
10. Pay, close the browser before it returns → the webhook confirms the order.
11. Cash on delivery order (if switched on).
12. Sign up, log in, log out, forgot password (email arrives).
13. My orders, invoice; the invoice link opened in another browser without the key is "not found".
14. Mark dispatched with a consignment number → email; Track order finds it.
15. Cancel an order → stock comes back.
16. Admin → Notifications: both test buttons arrive. A COD order asks YES / NO on WhatsApp; the reply shows on the order.
17. The order page lists each message with its status.

## 4. Rolling back
- **Code:** Coolify → Deployments → the last good one → **Redeploy**.
- **Data:** stop the app, restore the last backup in the database's Backups tab, start the app. Orders made after the
  backup are lost, so note them from the order emails and the Cashfree dashboard first.
- A refund is never sent by the app: cancel / refund in the dashboard changes the order, the money is returned in the Cashfree dashboard.

## Messages
Everything goes through `src/lib/notifications/` into the table `amaris_notifications` and is sent in the background: at
once, then up to 3 more tries (1, 5 and 15 minutes). A failed message can be sent again from the order page. A broken
email or WhatsApp service never stops an order. Old messages are not sent when a channel is switched on later.

## Limits to know
- The whole catalogue and all orders are kept in memory and changes are saved one at a time. That suits a boutique
  (hundreds of products, thousands of orders); past roughly 50,000 orders, move to per-query SQL.
- A customer paying holds the items for 20 minutes. Unpaid orders close after 24 hours.
