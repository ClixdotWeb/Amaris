# Release: `launch-fixes` → live (Coolify)

Do these steps in order. Live today runs commit `1fad312`. The database needs **no migration**: the data format (`STORE_SCHEMA = 3`) is unchanged, and the new order fields are optional.

---

## 1. Before you start

1. **Back up the database.**
   - Coolify → `amaris-db` → **Backups** → **Backup now**.
   - Wait until it shows as finished.
   - Download it, or check it was saved off the server (S3).
   - Do not continue without a backup.
2. **Note what is live now:**
   - Coolify → the app → **Deployments**: the current commit should be `1fad312`. You need it for a rollback.
3. **Pick a quiet time.** During the switch, Coolify briefly runs the old and new containers together. That is safe (tested: no lost or duplicate orders), but avoid a sale or an announcement at that moment.

## 2. Merge

```
git checkout main
git merge --ff-only launch-fixes      # or open a pull request and merge it
git push origin main
```

`production-ready` can be updated the same way if you keep using it.

## 3. Environment variables (Coolify → the app → Environment Variables)

**Unchanged and required:**
- `DATABASE_URL`
- `ADMIN_SESSION_SECRET` (32+ random characters)
- `NEXT_PUBLIC_SITE_URL` (**build variable**)
- `CLOUDINARY_*`
- email: `EMAIL_*`, `SMTP_*`, `ADMIN_NOTIFY_EMAIL`

**New (all optional; empty means off):**

| Variable | Kind | What it does |
|---|---|---|
| `SENTRY_DSN` | runtime | Server error reports (payments, webhooks, failed messages, health) |
| `NEXT_PUBLIC_SENTRY_DSN` | **build variable** | Browser error reports. Changing it needs a rebuild |
| `SENTRY_ENVIRONMENT` | runtime | E.g. `production` |

**When the real domain arrives:**
- Set `NEXT_PUBLIC_SITE_URL=https://<domain>` (build variable) and **redeploy**, so it is rebuilt.
- Until then, the sslip address answers `noindex` and robots.txt `Disallow: /`, on purpose.
- Only that exact host is indexed. Redirect `www.<domain>` to `<domain>` in Coolify.

**Razorpay**, when the account is ready:
- `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`: test keys first, then live keys.
- `RAZORPAY_WEBHOOK_SECRET`.
- Webhook URL `https://<domain>/api/webhooks/razorpay`, events `payment.captured` and `payment.failed`.

## 4. Deploy

1. Coolify → the app → **Redeploy** (or **Deploy** after the push).
2. Watch **Deployment Logs** until you see "Rolling update completed" and "healthy".
3. If the health check never turns healthy, Coolify keeps the old container. Read the logs before trying again.

## 5. Smoke test (about 10 minutes)

| # | Check | Expected |
|---|---|---|
| 1 | `https://<site>/api/health` | `{"status":"ok"}` |
| 2 | Home, a category, a product page | Load with photos |
| 3 | `/robots.txt` on the sslip address | `Disallow: /` (and `noindex` header) |
| 4 | Admin login | **Every admin must sign in again** (sessions are now tied to the password; expected) |
| 5 | Admin → Admins → "Your password" | Card is there. Optionally change the bootstrap password |
| 6 | Admin → Orders → open an old order | "Placed" date and payment date look right |
| 7 | Add to cart → checkout → fill in → Continue to payment | Pay page opens. Press Back: details still filled in |
| 8 | Press "Continue to payment" again with nothing changed | **Same order number** as before |
| 9 | Log out → open checkout | Form is empty (no previous details) |
| 10 | Admin → Notifications → Send test email | Arrives |
| 11 | If `SENTRY_DSN` is set: send a POST to `/api/webhooks/razorpay` with header `x-razorpay-signature: x` | 400, and a "bad signature" warning in Sentry with no email or cookie in it |
| 12 | With Razorpay test keys: one full test payment | Order paid, confirmation email, webhook seen in Razorpay |

Unpaid test orders close by themselves after 24 hours. Cancel paid test orders in Admin → Orders.

## 6. Rollback (if something is wrong)

1. Coolify → the app → **Deployments** → the `1fad312` deployment → **Redeploy**. Or check out `1fad312` and push it to `main`.
2. **The data stays as it is: do not restore the backup for a code rollback.** Tested on PostgreSQL 17: the old version reads and updates orders made by the new one and keeps their new fields.
3. Admins sign in again (old-style sessions).
4. Restore the database backup **only** if data itself was damaged. Everything written after the backup (orders, customers) is then lost, so export or note those orders first.

## 7. After the release

- [ ] Razorpay: test keys → test payment → live keys → webhook
- [ ] Real prices, sale prices and stock for every product
- [ ] Scheduled database backups (daily, off the server), and one test restore
- [ ] Domain, then `NEXT_PUBLIC_SITE_URL`, then redeploy, then Brevo domain sender `orders@<domain>`
- [ ] Accountant: GST invoice breakup and invoice numbering (H-5, M-5)
- [ ] Uptime monitor on `/api/health` (e.g. UptimeRobot), and Sentry DSN if wanted
