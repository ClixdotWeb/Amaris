# Release: `cashfree` → live (Coolify)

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
git merge --ff-only cashfree          # contains launch-fixes too; or open a pull request and merge it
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
| `NEXT_PUBLIC_SENTRY_ENVIRONMENT` | build variable (optional) | Same name for browser reports. Empty = `production` |

**When the real domain arrives:**
- Set `NEXT_PUBLIC_SITE_URL=https://<domain>` (build variable) and **redeploy**, so it is rebuilt.
- Until then, the sslip address answers `noindex` and robots.txt `Disallow: /`, on purpose.
- Only that exact host is indexed. Redirect `www.<domain>` to `<domain>` in Coolify.

**Cashfree** (full guide: [`docs/CASHFREE.md`](CASHFREE.md)):
- `CASHFREE_APP_ID` and `CASHFREE_SECRET_KEY`: runtime, never build variables.
- `CASHFREE_ENV`: `sandbox` with sandbox keys, `production` with live keys. Empty or anything else = online payment off (COD still works).
- Webhook (Cashfree dashboard → Developers → Webhooks): `https://<domain>/api/webhooks/cashfree`, events **Success Payment**, **Failed Payment**, **User Dropped Payment**. Signed with the same secret key; there is no extra webhook secret.
- **Remove** the old `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` from Coolify, if they were ever added. They are no longer read.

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
| 11 | Send a POST to `/api/webhooks/cashfree` with headers `x-webhook-signature: x` and `x-webhook-timestamp: 1` | 400 (and, if `SENTRY_DSN` is set, a "bad signature" warning in Sentry with no email or cookie in it) |
| 12 | With Cashfree **sandbox** keys: pay `testsuccess@gocash`, fail `testfailure@gocash`, close the window once | Paid / unpaid + "try again" / unpaid; Admin shows each; webhook deliveries are "200" in Cashfree's dashboard |
| 13 | Pay online, close the tab before it returns | Order shows Paid within about 5 minutes (webhook or re-check) |

Unpaid test orders close by themselves after 24 hours. Cancel paid test orders in Admin → Orders.

## 6. Rollback (if something is wrong)

1. Coolify → the app → **Deployments** → the previous deployment → **Redeploy**. Or check out that commit and push it to `main`.
   - **Before rolling back past the Cashfree change, check the Cashfree dashboard for payments.** The older versions only know Razorpay, so they can't record a Cashfree payment that arrives after the rollback. For any Cashfree payment on an unpaid order, either redeploy the Cashfree version again (its 5-minute re-check confirms the order) or confirm and refund by hand.
2. **The data stays as it is: do not restore the backup for a code rollback.** Tested on PostgreSQL 17: the old version reads and updates orders made by the new one and keeps their new fields.
3. Admins sign in again (old-style sessions).
4. Restore the database backup **only** if data itself was damaged. Everything written after the backup (orders, customers) is then lost, so export or note those orders first.

## 7. After the release

- [ ] Cashfree: sandbox keys → test payments (docs/CASHFREE.md §4) → KYC + domain whitelisting → production keys + webhook
- [ ] Real prices, sale prices and stock for every product
- [ ] Scheduled database backups (daily, off the server), and one test restore
- [ ] Domain, then `NEXT_PUBLIC_SITE_URL`, then redeploy, then Brevo domain sender `orders@<domain>`
- [ ] Accountant: GST invoice breakup and invoice numbering (H-5, M-5)
- [ ] Uptime monitor on `/api/health` (e.g. UptimeRobot), and Sentry DSN if wanted
