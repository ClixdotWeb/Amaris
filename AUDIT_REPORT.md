# Amaris Boutique – Pre-launch Audit (full report)

**Last updated:** 29 December 2026
**Code:** branch `launch-fixes` (14 commits on top of `production-ready` / `1fad312`, which is what is live). Not merged, not deployed.
**Deploy steps:** [`docs/RELEASE.md`](docs/RELEASE.md)

**How it was checked:**
- Code review of every change; `tsc`, lint, unit tests and the production build.
- Two databases: the file store, and a throw-away **PostgreSQL 17.12** server (also old and new versions side by side).
- The built app driven in Chrome (puppeteer, 4 screen widths, axe accessibility checks), and in **WebKit and Firefox** (Playwright, over local HTTPS).
- Read-only checks of the live sslip site.

**Safety:**
- No live keys and no production data were used, and no email or WhatsApp was sent.
- Razorpay and Sentry were replaced by local stand-ins.
- Local test data was restored afterwards.

---

## 1. Verdict

**Code: SAFE TO MERGE.** Every fix was written test-first. All tests pass on both stores, the build passes, and old and new versions work together on PostgreSQL 17. A rollback needs no data change.

**Launch: NOT YET.** These are not code problems:

| # | Blocker | Who |
|---|---|---|
| C-1 | No payment method live: Razorpay account, KYC and keys; COD decision | Client + you |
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
| Payments | Razorpay (order, browser verify, webhook `payment.captured` / `payment.failed`) and COD. **No keys set** | `src/lib/razorpay.ts`, `src/app/(shop)/checkout/pay/actions.ts` |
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
| C-1 | CRITICAL | No live payment method | **OPEN**: needs Razorpay keys / COD decision | – |
| H-1 | HIGH | A reused unpaid order skipped stock and coupon holds | **FIXED** | `976230a`: 4 tests, file store + PG17, parallel |
| H-2 | HIGH | No coupon or stock check before online payment | **FIXED** (stock had the same gap) | `42e72ce`: 5 tests, Razorpay mocked |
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
- **Late payments:** if money arrives after the hold ended, or the order was cancelled, the order is kept or noted, the shop is alerted to refund in Razorpay, and Sentry gets a report.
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
- Razorpay or WhatsApp webhooks with a bad signature;
- failed payments (by order number only);
- payment amount not matching the order;
- a Razorpay order that couldn't be created;
- money arriving for a closed order;
- an order paid without enough stock, or over its coupon limit;
- emails or WhatsApp messages that finally failed, and WhatsApp messages Meta couldn't deliver;
- a failing health check;
- any uncaught server error.

**What is never sent:**
- Sentry 11 collects personal data by default; every category is switched off: user info, cookies, headers, bodies, query strings, local variables, database data.
- Every event is cleaned again: emails, UPI ids, phone and card numbers, Razorpay ids, signed links.
- Order numbers (AMR…) stay, so the shop can find the order.

**Proof:** the built app sent a real report to a local stand-in for Sentry. The report arrived, and none of the email, the two cookies, the order key, the phone number or the payment id in that request was in it.

**CSP:** the Sentry host is allowed only when the browser DSN is set.

---

## 7. Features

| Feature | Status |
|---|---|
| Home, categories, collections, new arrivals, hot deals, premium, search | Complete, browser-tested |
| Category chips, sorting, pagination | Complete: 32/32 browser checks, desktop and mobile |
| Product page (sizes, colours, metres, stitching, measurements, size chart, reviews) | Complete |
| Cart (today's prices), coupon preview | Complete |
| Checkout (Back keeps details, double click = one order, server re-pricing) | Complete, tested |
| Online payment (Razorpay) | Built and tested with a mock; **needs keys** |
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
| Unit tests, file store | **102 passed**, 4 skipped (Postgres-only) |
| PostgreSQL 17.12, each file on a fresh database | remediation 35, queue 4, admin-password 4, indexing 5, monitoring 6, health 1: **55 passed** |
| Old ↔ new versions on PostgreSQL 17.12 | 4/4 steps |
| Production build | pass |
| `npm audit --omit=dev` | 1 high + 1 moderate, both postcss inside Next (M-4); Sentry added none |
| Browser: main flow in WebKit desktop, WebKit iPhone 13, Firefox desktop, Firefox mobile | 9/9 steps each |
| Browser: listings 32/32, COD 11/11, M-9 + L-1…L-6 7/7, privacy 2/2 | pass |

**Note:** `tests/notifications.test.ts` reads the file store's JSON directly, so it runs on the file store only (the Postgres queue has its own tests).

---

## 9. Not tested yet, and what is needed

| Not tested | Needed |
|---|---|
| Real Razorpay (pay, fail, cancel, webhook) | Razorpay test keys + webhook secret |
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
- [ ] Razorpay: test keys → full test payment → live keys + webhook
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
