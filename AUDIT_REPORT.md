# Amaris Boutique – Pre-launch Audit (full report)

**Last updated:** 29 December 2026
**Code:** branch `cashfree` = `launch-fixes` (15 commits) + the switch from Razorpay to **Cashfree** (on top of `production-ready` / `1fad312`, which is what is live). Not merged, not deployed.
**Cashfree guide (sandbox testing, going live):** [`docs/CASHFREE.md`](docs/CASHFREE.md)
**Deploy steps:** [`docs/RELEASE.md`](docs/RELEASE.md)

**How it was checked:**
- Code review of every change; `tsc`, lint, unit tests and the production build.
- Two databases: the file store, and a throw-away **PostgreSQL 17.12** server (also old and new versions side by side).
- The built app driven in Chrome (puppeteer, 4 screen widths, axe accessibility checks), and in **WebKit and Firefox** (Playwright, over local HTTPS).
- Read-only checks of the live sslip site.

**Safety:**
- No live keys and no production data were used, and no email or WhatsApp was sent.
- Cashfree (and before it Razorpay) and Sentry were replaced by local stand-ins; no Cashfree key exists or was used.
- Local test data was restored afterwards.

---

## 1. Verdict

**Code: SAFE TO MERGE** (including the Cashfree switch, section 6b: 32 Cashfree tests on both stores, 6 browsers; a real sandbox payment still needs sandbox keys). Every fix was written test-first. All tests pass on both stores, the build passes, and old and new versions work together on PostgreSQL 17. A rollback needs no data change.

**Launch: NOT YET.** These are not code problems:

| # | Blocker | Who |
|---|---|---|
| C-1 | No payment method live: Cashfree account, KYC, domain whitelisting and keys; COD decision | Client + you |
| H-3 | Placeholder prices and stock in the catalogue | Client |
| H-4 | Database backups not confirmed; no test restore yet | You (Coolify) |
| H-5 | "Tax Invoice" has no GST breakup; invoice numbering (M-5) | Accountant |
| H-6 | No real domain yet (the code side is done: only the real domain can be indexed) | You |

---

## 2. Project details

| Item | Found | Evidence |
|---|---|---|
| Stack | Next.js 15.5.29 (App Router), React 19.1, TypeScript 5.9, Tailwind 4 | `package.json` |
| Database | PostgreSQL 17 on Coolify (`amaris_*` tables, JSONB rows, whole store in memory, one locked write at a time); a JSON file store locally | `src/lib/db/pg/store.ts` |
| ORM / migrations | None: custom store, upgrades in `upgrade()`, `STORE_SCHEMA = 3` (unchanged) | `src/lib/db/dev/store.ts` |
| Auth | Customers: scrypt, signed cookie, 30 days, tied to the password. Admins: signed cookie, 12 h, tied to the password | `src/lib/auth.ts`, `src/lib/admin/*` |
| Roles | Customer, and admin (one level: every admin can do everything) | `src/lib/admin/guard.ts` |
| Payments | **Cashfree** (official SDK `cashfree-pg` 6.0.6, API 2026-01-01; browser JS SDK popup; webhook; 5-minute re-check) and COD. **No keys set**. Razorpay removed; old Razorpay-paid orders stay readable | `src/lib/cashfree.ts`, `src/lib/payments.ts`, `src/app/api/webhooks/cashfree/route.ts` |
| Email | SMTP (Brevo, live and tested) or Resend; queue with retries | `src/lib/notifications/` |
| WhatsApp | Meta Cloud API, built but switched off | `src/lib/notifications/providers/whatsapp.ts` |
| Images | Cloudinary, signed uploads checked on the server | `src/lib/admin/cloudinary.ts` |
| Monitoring | **Sentry, new; off until a DSN is set** | `src/lib/monitoring.ts`, `src/instrumentation*.ts` |
| Hosting | Dockerfile on Coolify (Hetzner 2.31.76.33), health check `/api/health`, manual redeploy | `Dockerfile` |
| Analytics | Not present | – |

---

## 3. Status of every finding

Severity: CRITICAL (money loss, data leak, checkout broken) · HIGH · MEDIUM · LOW.

| ID | Sev. | Problem | Status | Commit / evidence |
|---|---|---|---|---|
| C-1 | CRITICAL | No live payment method | **OPEN**: needs Cashfree keys (sandbox → production) / COD decision | – |
| H-1 | HIGH | A reused unpaid order skipped stock and coupon holds | **FIXED** | `976230a`: 4 tests, file store + PG17, parallel |
| H-2 | HIGH | No coupon or stock check before online payment | **FIXED** (stock had the same gap) | `42e72ce`: 5 tests; re-run with Cashfree mocked |
| R-1 | HIGH | *(found in review)* An unpaid order could hold stock or a coupon **for ever** by re-opening payment | **FIXED**: holds restart only within 40 min of placing (≈1 h max) | `814ffde`: 3 tests, file store + PG17 |
| R-2 | HIGH | *(found in review)* After logout, the next person in the same tab saw the previous customer's checkout details; a new login even showed the old email | **FIXED**: details tagged with their owner and cleared on logout | `d605763`: browser test failed before, passes after |
| H-3 | HIGH | Placeholder prices and stock | **OPEN** (client data) | – |
| H-4 | HIGH | Backups not confirmed | **OPEN** (Coolify) | – |
| H-5 | HIGH | "Tax Invoice" without a GST breakup | **OPEN**: waiting for the accountant | – |
| H-6 | HIGH | Temporary sslip site indexable; no domain | **Code FIXED**; domain OPEN | `89f46a4`: 5 tests + checked on a real-domain build |
| M-1 | MEDIUM | Double click made two orders | **FIXED**: client guard + random checkout id on the server (never matched by email alone) | `1880996`: 4 tests incl. parallel route posts |
| M-2 | MEDIUM | Rate limits in process memory | OPEN (fine with one container) | – |
| M-3 | MEDIUM | Whole store copied on each write (scales to thousands of orders, not hundreds of thousands) | OPEN (later) | – |
| M-4 | MEDIUM | postcss advisory inside Next 15 (build-time only); fix needs Next 16 | OPEN (later) | `npm audit` |
| M-5 | MEDIUM | Order/invoice numbers have gaps (unpaid orders) | **OPEN**: waiting for the accountant | – |
| M-6 | MEDIUM | Cart coupon preview ignored other customers' holds | **FIXED** | `2b90e3a`: 3 tests |
| M-7 | MEDIUM | No error monitoring | **FIXED**: Sentry, off until a DSN is set (section 6) | `52cc97c`, `6f0de66`: 6 + 1 tests, real send checked |
| M-8 | MEDIUM | No admin "change password" | **FIXED**: Admin → Admins → "Your password" | `96493ba`: 4 tests |
| M-9 | MEDIUM | Back from payment emptied the checkout form | **FIXED** | `2b90e3a`: browser test |
| L-1 | LOW | Cart showed old prices | **FIXED** | `eece79d` |
| L-2 | LOW | Signed-in customers could open /signup and /login | **FIXED** | `eece79d` |
| L-3 | LOW | Login from /account/orders returned to /account | **FIXED** | `eece79d` |
| L-4 | LOW | Cart and 404 pages had the generic title | **FIXED** | `eece79d` |
| L-5 | LOW | Checkout step link had no accessible name | **FIXED** (axe 1 → 0) | `eece79d` |
| L-6 | LOW | Star-rating label not allowed (axe) | **FIXED** (axe 1 → 0) | `eece79d` |
| L-7 | LOW | WhatsApp button outside landmarks; heading order | OPEN | – |
| L-8 | LOW | Map embed, fonts, kids sizes, measurement list, Kids photo are placeholders | OPEN (client) | – |
| L-9 | LOW | 47 lint warnings (0 errors) | OPEN | – |
| L-10 | LOW | EU server: about 0.5 s network time from India | OPEN (CDN later) | – |
| R-3 | LOW | *(found in review)* robots.txt looks at X-Forwarded-Host, the noindex header at Host. Behind Coolify both are the real host, so no effect today; they would differ only if a proxy rewrote Host | OPEN | real-domain build test (section 5) |

**Counts:**
- **CRITICAL** 1 open.
- **HIGH**: 4 fixed (H-1, H-2, R-1, R-2), the code part of H-6 fixed; open: H-3, H-4, H-5 and the domain.
- **MEDIUM**: 5 fixed (M-1, M-6, M-7, M-8, M-9), 4 open.
- **LOW**: 6 fixed, 5 open.

---

## 4. Review findings in detail (latest round)

**R-1, endless hold (fixed).**
- Each time "Continue to payment" or "Pay online" was pressed, the order's 20-minute hold on stock and its coupon restarted. Re-opening payment every few minutes kept the last pieces, or a single-use code, blocked for ever.
- Now a hold restarts only within 40 minutes of placing the order (`restartHold`, `src/lib/db/dev/stock.ts`). After that the order can still be paid if the items are free, but it blocks nobody.

**R-2, personal details after logout (fixed).**
- Checkout details (name, phone, email, address) are kept per tab so Back doesn't lose them.
- They were not cleared on logout. The browser test showed the next person seeing customer A's name, address and email, and customer B getting A's email after signing in.
- Now the details carry their owner (signed-in email or "guest") and are only restored for that owner, and both logout buttons clear them (`src/components/account/SignOutForm.tsx`).

**Checked and correct:**
- **Another customer's order:** never handed to someone else. Reuse needs this browser's signed orders cookie, or the page's random 128-bit attempt id, **plus** the same email and the same checkout fingerprint.
- **Late payments:** if money arrives after the hold ended, or the order was cancelled, the order is kept or noted, the shop is alerted to refund in the payment dashboary, and Sentry gets a report.
- **Webhook idempotency:** a payment reported twice changes nothing (existing tests).
- **Admin password change:**
  - needs the current password; 5 wrong tries per 15 minutes;
  - every other session ends; this browser stays signed in;
  - the activity log says "Changed their password", and no password is logged anywhere.
- **Order status changes:** checked inside the locked write; two admins at once → exactly one wins.
- **Stock restore and historical reports:** stock restore is unchanged; old orders keep their dates (`paid_at` falls back to `created_at`).

---

## 5. Deploy safety (tested on PostgreSQL 17.12)

| Question | Answer | Evidence |
|---|---|---|
| What does `upgrade()` change in existing data? | **Nothing**: `STORE_SCHEMA` is 3 in both versions, so `upgrade()` returns at once. The new order fields (`paid_at`, `held_at`, `checkout_hash`, `attempt_id`) are optional and only written to new or changed orders | code + test |
| New version on old data | Reads all orders the live version wrote. Old paid orders keep their dates and reports; untouched rows stay byte-for-byte identical; allowed status changes work | cross-version test, step 2 |
| Rollback to `1fad312` | Works without any data change. The old version reads and updates orders made by the new one, keeps their new fields, and takes new orders | step 3 |
| Old and new containers at the same time (Coolify rolling update) | 25 + 25 orders written in parallel by the two versions: **50 saved, 0 lost, all order numbers unique**. Each write locks the version row and reloads if the other version changed anything | step 4 |
| `/api/health` with the database down | **503** `{"status":"error"}` (and reported to Sentry) | `tests/health.test.ts` |

**Indexing on a build with a real domain** (`NEXT_PUBLIC_SITE_URL=https://amarisboutique.example`):
- apex domain: indexable, robots Allow;
- `www`: noindex (redirect www → apex in Coolify);
- sslip: noindex + robots `Disallow: /`;
- apex with `:443` or in upper case: indexable;
- while the site URL itself is the sslip address: noindex everywhere (checked on the build).

---

## 6. Error monitoring (M-7)

**Turning it on:**
- `SENTRY_DSN` (run time) for the server.
- `NEXT_PUBLIC_SENTRY_DSN` (build time) for the browser.
- Without them, nothing is loaded or sent. The browser bundle is unchanged (103 kB) and the middleware too (35 kB).

**What gets reported:**
- Cashfree or WhatsApp webhooks with a bad signature;
- failed payments (by order number only);
- payment amount not matching the order;
- a Cashfree order that couldn't be created, or Cashfree being unreachable when checking a payment;
- a Cashfree payment whose amount, currency or order doesn't match;
- money arriving for a closed order;
- an order paid without enough stock, or over its coupon limit;
- emails or WhatsApp messages that finally failed, and WhatsApp messages Meta couldn't deliver;
- a failing health check;
- any uncaught server error.

**What is never sent:**
- Sentry 11 collects personal data by default; every category is switched off: user info, cookies, headers, bodies, query strings, local variables, database data.
- Every event is cleaned again: emails, UPI ids, phone and card numbers, Cashfree payment sessions and `cf_*` fields, customer details, signed links.
- Order numbers (AMR…) stay, so the shop can find the order.

**Proof:** the built app sent a real report to a local stand-in for Sentry. The report arrived, and none of the email, the two cookies, the order key, the phone number or the payment id in that request was in it.

**CSP:** the Sentry host is allowed only when the browser DSN is set.

---

## 6b. Payments: Cashfree (replaces Razorpay)

**What changed:** Razorpay's code, package, routes (`/api/webhooks/razorpay`, `/api/checkout/verify`), environment names, CSP hosts and texts are removed. Cashfree is built in its place, following Cashfree's documentation (read 29 December 2026) and the official SDKs.

| Requirement | How it is met | Tested |
|---|---|---|
| Keys | `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY` (server only), `CASHFREE_ENV` = sandbox \| production; anything else → no online payment | yes |
| Official SDK | `cashfree-pg` 6.0.6 (API 2026-01-01). **Its built-in error analytics is ON by default and sends errors to Cashfree's Sentry**: switched off | yes |
| Amounts | Our paise → Cashfree rupees (2 decimals) and back with `toRupees` / `toPaise`; round trips exact | yes (8 values + float noise) |
| Order created on the server from the saved total | `startOnlinePayment`; the browser sends no amount | yes |
| Checkout | Cashfree JS SDK popup with `payment_session_id`; the result is always re-checked on the server | script + CSP checked in Chrome; popup needs sandbox keys |
| Paid only when real | Cashfree Get Order = **PAID** + id + shop order tag + amount + INR match + a SUCCESS payment of that amount | wrong amount, wrong currency, other order, signed-but-unpaid: all refused |
| Webhook signature | Base64 HMAC-SHA256 of timestamp + **raw** body with the secret key, constant-time compare, before parsing (the SDK's own check uses `===`) | wrong signature, changed body, missing headers, 170.00 vs 170 |
| Duplicate / late / parallel / out-of-order events | Webhook only names the order; the state is asked of Cashfree; payOrder is idempotent | 3 webhooks + return + re-check in parallel → paid once, stock taken once |
| A failed event never undoes a paid order | Failed / dropped only note an order still waiting for payment | yes |
| No webhook at all | Every 5 minutes unpaid orders with a Cashfree attempt are re-checked | yes |
| One Cashfree order per attempt, no double charge | ACTIVE reused (also by parallel presses: 3 at once → 1 Cashfree order); a new attempt only after EXPIRED / TERMINATED; COD first terminates any open attempt; a second payment on another attempt is flagged for refund | yes |
| Expiry = 20-minute hold | `order_expiry_time` = now + 20 min (dashboard minimum 5 min per docs) | yes |
| H-1, H-2, M-1, R-1 | Unchanged; the H-2 tests re-run against the Cashfree fake | yes |
| Cashfree down | Starting: clear message, nothing created, next try works; webhook: 500 so Cashfree retries; re-check: counts it and moves on | yes |
| Old orders | Razorpay-paid orders keep `razorpay_*` fields (read only) and show as Razorpay | yes |
| Sentry | Cashfree sessions, `cf_*` fields, customer details never sent | yes |

**Found and fixed during this work:** switching to cash on delivery after opening the Cashfree window could have let a customer pay twice (online and COD). COD now terminates any open Cashfree order first. If Cashfree can't be reached, COD waits; if the order was already paid online, it is confirmed as online. 3 tests: they failed first, then passed.

**Decisions to know:**
- Cashfree's docs don't say how to get a new payment session for the same order, so an expired attempt is replaced by a new Cashfree order (`…_2`) only once the old one can no longer be paid.
- Docs say an EXPIRED order can still turn PAID if a payment started in time; that is caught as a second payment and flagged for refund.
- The CSP allows `sdk.cashfree.com` and `*.cashfree.com`. The docs list no CSP domains, so the exact popup hosts need a sandbox run to confirm.
- Rolling back to a version before this change can't record Cashfree payments: see `docs/RELEASE.md` §6.

---

## 7. Features

| Feature | Status |
|---|---|
| Home, categories, collections, new arrivals, hot deals, premium, search | Complete, browser-tested |
| Category chips, sorting, pagination | Complete: 32/32 browser checks, desktop and mobile |
| Product page (sizes, colours, metres, stitching, measurements, size chart, reviews) | Complete |
| Cart (today's prices), coupon preview | Complete |
| Checkout (Back keeps details, double click = one order, server re-pricing) | Complete, tested |
| Online payment (Cashfree) | Built; tested with an in-memory Cashfree (32 tests, both stores); Cashfree's script checked in the browser; **needs sandbox keys** for a real test |
| Cash on delivery | Complete: 11/11 browser checks; **off** in settings |
| Order success, invoice, tracking | Complete; invoice lacks GST breakup (H-5) |
| Accounts (sign-up, login, logout, reset, verify, addresses, orders) | Complete |
| Admin (22 pages + change password) | Complete |
| Email | Live (Brevo); WhatsApp built, off |
| Error monitoring | Built; needs a DSN to switch on |
| Wishlist, return requests, refund API, analytics, admin roles | Not built (not in the brief) |

---

## 8. Tests (final run, 29 December 2026)

| Check | Result |
|---|---|
| `tsc` | 0 errors |
| lint | 0 errors, 47 warnings |
| `check:admin` | pass |
| Unit tests, file store | **134 passed**, 4 skipped (Postgres-only) |
| PostgreSQL 17.12, each file on a fresh database | **cashfree 32**, remediation 35, queue 4, admin-password 4, indexing 5, monitoring 6, health 1: **87 passed** |
| Old ↔ new versions on PostgreSQL 17.12 | 4/4 steps (run on `launch-fixes`; not re-run after the Cashfree switch, which only adds optional order fields) |
| Production build | pass |
| `npm audit --omit=dev` | 1 high + 1 moderate, both postcss inside Next (M-4); Sentry and the Cashfree SDK added none |
| Browser (after the Cashfree switch): main flow in **Chrome desktop, Chrome Pixel 7, WebKit desktop, WebKit iPhone 13, Firefox desktop, Firefox mobile** | 9/9 steps each (test payment) |
| Browser: COD 11/11 (with Cashfree switched on), Cashfree script loads under the CSP with no violations, webhook bad signature → 400, old Razorpay webhook → 404 | pass |
| Browser (earlier rounds): listings 32/32, M-9 + L-1…L-6 7/7, privacy 2/2 | pass |

**Note:** `tests/notifications.test.ts` reads the file store's JSON directly, so it runs on the file store only (the Postgres queue has its own tests).

---

## 9. Not tested yet, and what is needed

| Not tested | Needed |
|---|---|
| A real Cashfree sandbox payment (popup, success, failure, cancel, real webhook delivery, the frame/redirect hosts the popup uses) | Cashfree **sandbox** App ID + Secret Key, and the webhook set up (docs/CASHFREE.md) |
| Sentry's own dashboard | A Sentry project DSN |
| WhatsApp messages | Meta Business setup + approved templates |
| Each email per event in a real inbox (only the test email checked) | OK to send test orders to a chosen mailbox |
| Admin image upload | A Cloudinary test folder (local keys are the real account) |
| Live COD setting, backup status | Coolify screenshot or access |
| Core Web Vitals on the real domain | The domain |

---

## 10. Launch checklist

- [ ] Merge `launch-fixes`, deploy as in `docs/RELEASE.md` (backup first)
- [ ] All admins sign in again; change the bootstrap admin password
- [ ] Cashfree: sandbox keys → test payments (docs/CASHFREE.md §4) → KYC + domain whitelisting → production keys + webhook
- [ ] COD on or off (and fee / limit)
- [ ] Real prices, sale prices, stock
- [ ] Daily database backups off the server + one test restore
- [ ] Domain → `NEXT_PUBLIC_SITE_URL` → redeploy; www → apex redirect
- [ ] Brevo sender on the domain (`orders@<domain>`)
- [ ] Accountant: GST invoice + numbering
- [ ] Uptime monitor on `/api/health`; Sentry DSN if wanted
- [ ] One full customer and admin journey on the live domain

---

## 11. Questions for you

1. COD at launch? If yes, what fee and what maximum order value?
2. Are prices GST-inclusive? Which HSN codes and rates? (H-5)
3. Does the accountant need a separate invoice number series? (M-5)
4. Where should backups go (which S3-compatible storage)?
5. Sentry: create a project and add the DSN?
6. One admin role enough, or staff accounts with fewer rights?
