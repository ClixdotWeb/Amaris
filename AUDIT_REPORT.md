# Amaris Boutique – Pre-launch Audit

**Date:** 28 December 2026
**Code:** branch `production-ready`, commit `1fad312`, plus the uncommitted remediation in the working tree (26 changed and 2 new files; see `Amaris-Remediation-Report-2026-12-28`)
**How it was tested:**
- Code reading.
- `tsc`, lint, unit tests and the production build.
- The production build run locally (`next start`) against the local file store, with test payments. Chrome was driven by puppeteer at 4 screen widths, plus axe accessibility checks.
- Throw-away PostgreSQL 17.12 for the database tests.
- Read-only `curl` checks against the live sslip site.

**Safety:**
- No live keys exist or were used. No production data was touched, and no email or WhatsApp was sent (both switched off locally).
- Local test orders were removed afterwards by restoring the dev-store backup.
- No code was changed by this audit.

---

## 0. Fix status (branch `launch-fixes`, 28 December 2026, not merged, not deployed)

Every fix was written test-first: the test failed on the old code, then passed after the change. H-1, H-2 and M-1 were also run on PostgreSQL 17.12 with parallel requests.

| ID | Status | Commit | Evidence |
|---|---|---|---|
| (remediation) | Committed as checkpoint | `a41cfdc` | Baseline: 66 passed (file store), PG17 15 + 4 passed |
| **H-1** | **FIXED** | `976230a` | 4 tests (stock held, coupon held, own order still reused, 3 in parallel) fail before, pass after (file store and PG17). A reused order now also restarts its own hold (`held_at`); without that, the parallel test showed a second buyer could take the last piece |
| **H-2** | **FIXED** (stock had the same gap: fixed too) | `42e72ce` | 5 tests (coupon at limit, coupon held, stock held, success holds items again and reuses the Razorpay order, parallel). Razorpay mocked, never contacted. See note 1 |
| **M-1** | **FIXED** | `1880996` | Client: ref guard. Server: random checkout attempt id + email + fingerprint, never email alone. 4 tests, including two parallel route posts → one order, and the same email from another checkout → a different order |
| **M-8** | **FIXED** | `96493ba` | Admin → Admins → "Your password": current password required, 5 wrong tries per 15 min, 10+ characters, confirmed, different. This browser stays signed in, every other session ends. 4 tests |
| **H-6** (code) | **FIXED** (code); the domain itself is still open | `89f46a4` | `robots.txt` per request: `Disallow: /` unless the request is on the real domain; `X-Robots-Tag: noindex` on every other host. 5 tests, plus checked on the built server |
| **M-6** | **FIXED** | `2b90e3a` | The cart preview counts other customers' holds, not this browser's own. 3 tests |
| **M-9** | **FIXED** | `2b90e3a` | Address, email and notes kept per tab; the confirmation ticks are asked again; cleared after payment. Browser test failed on the old build (all fields empty), passes on the new one |
| **L-1** | **FIXED** | `eece79d` | Cart, checkout and Buy now show today's price (`currentPrices`). Unit test, plus a browser test (price raised after adding to cart → checkout shows the new price) |
| **L-2** | **FIXED** | `eece79d` | `/signup` and `/login` redirect a signed-in customer (browser test) |
| **L-3** | **FIXED** | `eece79d` | `/account/orders` → login `next=/account/orders`. The path comes from middleware, so a visitor can't set it (browser test) |
| **L-4** | **FIXED** | `eece79d` | Titles "Your cart" and "Page not found" (browser test) |
| **L-5** | **FIXED** | `eece79d` | axe `link-name` on checkout: 1 → 0 |
| **L-6** | **FIXED** | `eece79d` | axe `aria-prohibited-attr` on the product page: 1 → 0 |
| C-1, H-3, H-4, H-6 (domain) | **OPEN**: configuration and client data, not code | – | Unchanged |
| H-5, M-5 | **OPEN: on hold** (waiting for the accountant) | – | Not touched, as instructed |
| M-2, M-3, M-4, M-7, L-7 … L-10 | **OPEN** (not in this round) | – | Unchanged |

**Note 1 (H-2): what if the coupon or stock runs out while the Razorpay window is already open?**
- Opening the payment restarts the order's 20-minute hold. Razorpay's window closes at 15 minutes, so for its whole life no other checkout can take those items or that coupon (tested).
- What remains:
  - a payment that completes **after** the hold ended (for example, a UPI request approved very late);
  - stock lowered by hand in Admin → Inventory meanwhile.
- In those cases the money has already been taken, so the order is kept as paid. A note is added to the order and the shop is alerted (stock short, or coupon over its limit) so it can refund in Razorpay. This is the existing, tested behaviour.

**Browser testing this round (local build, file store, test payments, notifications off; local data restored afterwards):**

| Test | Result |
|---|---|
| Category chips, sorting (price ↑/↓ on page 1 and continued on page 2), pagination (24 + 6 with 30 temporary products), odd URLs (`?page=999/-3/abc`, `?sort=hack`), search pagination; desktop 1366 and mobile 390 | **32/32 pass** |
| COD end to end: offered, ₹40 charge shown and added once, order paid + COD pending, `paid_at` set, stock −1, no double fee on revisit, over the cap → not offered, admin confirms | **11/11 pass** |
| Main flow in Playwright (home → category → product → cart → checkout → test UPI → success → cart empty) over local HTTPS: **WebKit desktop, WebKit iPhone 13, Firefox desktop, Firefox mobile** | **9/9 steps in all four** |
| M-9 and L-1 … L-6 browser checks | **7/7 pass** (all 7 failed on the old build) |

**New observations (not bugs):**
- **WebKit over plain http:** the order cookie is `Secure` in production builds. WebKit drops it on http://127.0.0.1, which gives a 404 on the pay page. Chrome and Firefox allow it on localhost. Over HTTPS (like the live site) WebKit passes, so there is no production impact. Local WebKit testing needs HTTPS.
- **Console "Failed to fetch RSC payload" (Firefox, WebKit):** only when a script jumps to another URL during Next.js link prefetching. With normal loading and link clicks: 0 errors in both browsers (checked).
- **Local saree "not enough stock" during repeated runs:** correct behaviour; the test runs had used up the local stock.

**Final checks:**
- `tsc`: 0 errors.
- lint: 0 errors, 47 warnings (unchanged).
- `check:admin`: pass.
- `npm test`: **92 passed**, 4 skipped (Postgres-only).
- PostgreSQL 17.12 run of all 4 database test files: **45 passed**.
- `npm run build`: pass.

---

## 1. Verdict: **READY AFTER FIXES**

> Update 28 Dec: H-1, H-2, M-1, M-6, M-8, M-9, L-1 … L-6 and the code part of H-6 are fixed on `launch-fixes` (section 0). Still blocking launch: C-1 (payments), H-3 (prices and stock), H-4 (backups), H-5 (invoice, waiting for the accountant), and the domain itself (H-6).

The application code is solid. Checkout, server-side pricing, payment verification, order access control, the admin guard and the security headers all held up in code review and in the browser. The site cannot launch yet for these reasons:

1. **No working payment method on the live site.** Razorpay has no account or keys yet (C-1).
2. **The uncommitted remediation has two gaps** that let a single-use coupon, or the last item in stock, be sold twice (H-1, H-2). They must be fixed before that work is committed.
3. **Launch data and setup:**
   - placeholder prices and stock (H-3);
   - no confirmed database backup (H-4);
   - an invoice titled "Tax Invoice" without a GST breakup (H-5);
   - no real domain, while the temporary one is open to search engines (H-6).

---

## 2. Project details (Phase 0)

| Item | What was found | Evidence | Confidence |
|---|---|---|---|
| Frontend | Next.js 15.5.29 (App Router), React 19.1.0, TypeScript 5.9.3 | `package.json` | Confirmed |
| Styling | Tailwind CSS 4 | `postcss.config.mjs`, `src/app/globals.css` | Confirmed |
| Backend | Next.js route handlers and Server Actions, same app | `src/app/api/**`, `**/actions.ts` | Confirmed |
| Database | PostgreSQL 17 on Coolify. Each table is `amaris_*` (id, JSONB data); the whole store is kept in memory and every write is serialized by a row lock. Locally, a JSON file in `.data/` | `src/lib/db/pg/store.ts`, `src/lib/db/store.ts` | Confirmed |
| ORM | **NOT FOUND**: custom store, no ORM, no migration files (upgrades in `upgrade()`) | `src/lib/db/dev/store.ts:76` | Confirmed |
| Auth | Custom, two separate systems by design: **customers** (scrypt, signed `amaris_customer` cookie, 30 days, tied to the password) and **admins** (signed `amaris_admin` cookie, 12 h, tied to the password after remediation). Not a conflict: separate cookies, purposes and signatures | `src/lib/auth.ts`, `src/lib/admin/session.ts`, `src/lib/customer/tokens.ts` | Confirmed |
| Payment | Razorpay (`razorpay@2.9.8`): order create, browser verify (`/api/checkout/verify`), webhook (`/api/webhooks/razorpay`: payment.captured, payment.failed). Env names `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | `src/lib/razorpay.ts`, `src/app/(shop)/checkout/pay/actions.ts` | Confirmed |
| Payment keys | **None set**, locally or live (the client has no Razorpay account yet) | `.env.local` (no RAZORPAY vars), user | Confirmed |
| COD | Yes, with a fee, a limit and WhatsApp YES/NO. **Off** by default | `src/lib/cod.ts`, `src/lib/data/mock.ts:149` | Confirmed (live setting not checked) |
| Test payments | Only with the file store and outside production (`TEST_PAYMENTS`) | `src/lib/data/mode.ts:12` | Confirmed |
| Hosting | Dockerfile (Node 22 alpine, standalone) on **Coolify** (Hetzner, 2.31.76.33), healthcheck `/api/health`. No CI/CD; deploys are a manual Redeploy | `Dockerfile`, `docs/DEPLOY.md` | Confirmed |
| Roles | **Customer** (own orders, addresses, account) and **admin** (everything in `/admin`). There are no admin sub-roles: every admin can do everything, including adding or removing admins | `src/lib/admin/guard.ts`, `src/app/admin/(panel)/users/actions.ts` | Confirmed |
| Email | SMTP (nodemailer; live via Brevo) or Resend, with a queue and retries | `src/lib/notifications/providers/email.ts` | Confirmed |
| SMS / WhatsApp | No SMS. WhatsApp through the Meta Cloud API, built but switched off | `src/lib/notifications/providers/whatsapp.ts` | Confirmed |
| Images | Cloudinary (signed browser uploads, verified on the server) | `src/lib/admin/cloudinary.ts` | Confirmed |
| Shipping | No courier API. India Post consignment numbers are entered by hand, and tracking links to the India Post site | `src/app/admin/(panel)/orders/actions.ts` | Confirmed |
| Analytics | **NOT FOUND** | – | Confirmed |
| Error monitoring | **NOT FOUND** (console logs only) | – | Confirmed |

---

## 3. Issue count

| Severity | Count |
|---|---|
| CRITICAL | 1 |
| HIGH | 6 |
| MEDIUM | 9 |
| LOW | 10 |

---

## 4. Feature completion (Phase 1)

| Feature | UI | API / action | Data | Status |
|---|---|---|---|---|
| Home, categories, collections, new arrivals, hot deals, premium | Yes | Server pages | products, categories, collections | Complete (browser-tested) |
| Search | `/search` | Server page | products | Complete (empty result tested) |
| Filters, sort, pagination | Listing pages | Server page | products | Present; **not browser-tested** |
| Product page (sizes, colours, metres, stitching, measurements, size chart) | Yes | – | products, variants | Complete; plain and sized products load |
| Reviews | Product page | `submitReview` | reviews (moderated) | Complete (code) |
| Cart | `/cart` (localStorage) | `/api/cart` (reminder copy) | carts | Complete: add, +/−, kept on reload (tested) |
| Coupons | Cart | `checkCoupon`, server re-check | coupons | Partial: see H-1, H-2, M-6 |
| Checkout | `/checkout` | `/api/checkout/create-order` | orders, order_items | Complete (tested); M-1, M-9 |
| Online payment | Pay page | Razorpay order, verify, webhook | orders | Built; **not configured** (C-1); test mode works |
| COD | Pay page | `placeCodOrder` | orders | Built; off |
| Order success, invoice, tracking | Yes | Server pages, `trackOrder` | orders | Complete (tested); invoice lacks GST (H-5) |
| Customer accounts | Sign-up, login, logout, reset, verify, addresses, orders | Server actions | customers | Complete (tested; reset needs email, which is live) |
| Customer cancellation, returns, refunds | – | – | – | **Missing by policy** (no cancellation); returns and refunds are handled by the shop off-site |
| Wishlist | – | – | – | **Missing** (not in the brief) |
| Admin (22 pages) | Yes | Server actions + 2 APIs | All | Complete: all 22 pages return 200 with no error screens (tested) |
| Notifications | Admin → Notifications | Queue worker | amaris_notifications | Complete (51 tests; live test email arrived) |

**Standard e-commerce features missing entirely:** wishlist, customer return/refund requests, an automated refund API, analytics, error monitoring, uptime alerts, and an admin "change my password" screen.

---

## 5. Findings (most severe first)

`Status`: CONFIRMED = tested or proven from the code · SUSPECTED = needs checking.

### CRITICAL

**C-1 · Checkout · CONFIRMED · no live payment method**
- **Where:** Coolify env (no `RAZORPAY_*`); `cod_enabled: false` (`src/lib/data/mock.ts:149`); `startOnlinePayment` (`src/app/(shop)/checkout/pay/actions.ts:45`).
- **Reproduce:** on the live site, place an order. The pay page shows "Payment isn't available right now" (or online only fails) unless COD has been switched on in the dashboard. The live COD setting was not checked.
- **Impact:** no sale is possible.
- **Fix:** Razorpay sign-up and KYC → test keys → one full test order → live keys and webhook secret. Decide on COD.
- **Effort:** S (config) + the client's KYC time.

### HIGH

**H-1 · Orders / coupons · CONFIRMED (probe, file store and PG 17) · a reused order skips stock and coupon holds (introduced by the uncommitted remediation)**
- **Where:** `src/lib/db/dev/extra.ts:602-608` returns the old order before the checks at `:610-612`.
- **Reproduce:**
  1. Customer X places an order and leaves for more than 20 minutes.
  2. Customer Y orders the last piece, or a single-use code.
  3. X presses "Place order" again with the same cart and gets the old order, while a new order would be refused.
- **Impact:** the item sells twice (refund needed), or a single-use code is used twice.
- **Fix:** on reuse, run `shortItems` and `couponUsedUp` without counting the order itself; otherwise fall through.
- **Effort:** S

**H-2 · Payments / coupons · CONFIRMED (code) · no coupon-limit check before online payment**
- **Where:** `src/app/(shop)/checkout/pay/actions.ts:40-63`.
- **Reproduce:** COD is refused because the coupon is used up → choose "Pay online" on the same order → pay at the discount. `payOrder` keeps it (a note only).
- **Impact:** coupon limits can be beaten.
- **Fix:** refuse before creating or reusing the Razorpay order when `used_count >= usage_limit`.
- **Effort:** S

**H-3 · Catalogue · CONFIRMED · placeholder prices and stock**
- **Where:** the live DB, seeded from `src/lib/data/catalog.json` (header in `src/lib/data/mock.ts:3`: "PLACEHOLDER prices").
- **Impact:** wrong charges, and stock that doesn't exist.
- **Fix:** the client enters the real values in Admin → Products and Inventory.
- **Effort:** S (client)

**H-4 · Database · SUSPECTED (couldn't check) · no backup or restore plan confirmed**
- **Where:** Coolify `amaris-db`; nothing in the repo schedules backups.
- **Impact:** orders and customers are lost on a server failure.
- **Fix:** Coolify scheduled backups to off-server S3 storage, then one test restore.
- **Effort:** S

**H-5 · Legal / invoice · CONFIRMED · "Tax Invoice" without a GST breakup**
- **Where:** `src/app/(shop)/order/invoice/[orderId]/page.tsx:11` (TODO), and `src/lib/notifications/invoicePdf.ts`. The browser test found a GSTIN but no CGST/SGST/IGST.
- **Impact:** an invoice that does not comply with GST rules. **Needs professional review.**
- **Fix:** the accountant confirms inclusive pricing, HSN codes and rates; add the breakup, or rename the document.
- **Effort:** M

**H-6 · Deployment / SEO · CONFIRMED · no real domain; the temporary site is indexable**
- **Where:** live `robots.txt` (`Allow: /`), sitemap and canonical all on the sslip URL. `NEXT_PUBLIC_SITE_URL` is a build argument (`Dockerfile`).
- **Impact:** wrong canonical URLs, email links on the temporary address, and possible duplicate indexing.
- **Fix:** domain → Coolify → `NEXT_PUBLIC_SITE_URL` → rebuild.
- **Effort:** S

### MEDIUM

| ID | Area | Status | File:line | Problem | How to reproduce | Impact | Fix | Effort |
|---|---|---|---|---|---|---|---|---|
| M-1 | Checkout | CONFIRMED (browser) | `src/components/checkout/CheckoutForm.tsx:60,110`; `create-order/route.ts` | Two clicks in the same instant create 2 unpaid orders (AMR1049/1050, 18 ms apart). The `busy` guard is React state, and reuse needs the cookie from the first answer | Fire two clicks on "Continue to payment" in one tick | Duplicate unpaid orders and wasted order numbers (no double charge: only one is paid) | Use a ref guard on the client; on the server, also reuse a same-fingerprint, same-email order from the last few seconds | S |
| M-2 | Security | CONFIRMED | `src/lib/admin/rateLimit.ts:4` | Rate limits are in process memory | Restart or redeploy → limits reset | Weaker brute-force protection across restarts; fine with one container | Accept, or move to Redis | M |
| M-3 | Performance | CONFIRMED | `src/lib/db/pg/store.ts:213` | Every write clones and diffs the whole store | Grows with the order count | Slower writes and memory growth after many thousands of orders | Move orders to real tables, or archive | L |
| M-4 | Dependencies | CONFIRMED | `npm audit --omit=dev` | postcss inside `next@15.5.29` has a high advisory; the fix needs Next 16 | `npm audit` | Low in practice (build-time CSS only) | Plan a Next 16 upgrade | M |
| M-5 | Invoice | CONFIRMED | `src/lib/db/dev/extra.ts` (`createOrder`) | Order or invoice numbers are given out before payment, so paid invoices have gaps | Abandon an order → the next paid number skips | GST numbering may need a clean series (**professional review**) | A separate invoice number when paid | M |
| M-6 | Coupons | CONFIRMED | `src/app/(shop)/cart/actions.ts:15` | The cart preview ignores other customers' 20-minute holds | A held single-use code shows "₹X off" in the cart, then checkout refuses | Confusing | Same hold rule in the preview | S |
| M-7 | Operations | CONFIRMED | – | No error monitoring or uptime alerts; console logs only | – | Failures go unnoticed | Sentry (or similar), plus an uptime check on `/api/health` | S |
| M-8 | Admin | CONFIRMED | – | No screen for an admin to change their password | – | The bootstrap password can only be changed in the DB | Add a change-password action (sessions already end on change) | S |
| M-9 | Checkout UX | CONFIRMED (browser) | `src/components/checkout/CheckoutForm.tsx:52-53` | Going back from the pay page empties the checkout form (email, name) | Checkout → pay page → Back | Re-typing; a new order if anything differs | Keep the details in sessionStorage | S |

### LOW

| ID | Area | Status | File:line | Problem | Fix |
|---|---|---|---|---|---|
| L-1 | Checkout | CONFIRMED | `src/components/checkout/useCheckoutItems.ts` | The checkout summary uses prices saved in the browser. The pay page and Razorpay show the real server total, so there is no wrong charge | Refresh prices on the checkout page |
| L-2 | Accounts | CONFIRMED (browser) | `src/app/(shop)/(auth)/signup/page.tsx` | The sign-up page opens while logged in | Redirect to `/account` |
| L-3 | Accounts | CONFIRMED | `src/app/(shop)/account/layout.tsx:12` | `/account/orders` while logged out → after login lands on `/account`, not the orders page | Pass the real path |
| L-4 | SEO | CONFIRMED (browser) | `src/app/(shop)/cart/page.tsx`, `src/app/not-found.tsx` | Cart and 404 pages have the generic title "Amaris Boutique" | Add titles |
| L-5 | Accessibility | CONFIRMED (axe) | `src/components/checkout/CheckoutSteps.tsx:5` | The "Cart" step link on checkout has no accessible name (serious) | Add a label |
| L-6 | Accessibility | CONFIRMED (axe) | `src/components/reviews/Stars.tsx:6` | `aria-label` on a plain span (serious) | `role="img"` |
| L-7 | Accessibility | CONFIRMED (axe) | WhatsApp floating button; `shop/[category]` cards | The button sits outside landmarks; heading order jumps to `h3` | Minor markup fixes |
| L-8 | Content | CONFIRMED | `src/config/site.ts:26`; `src/config/shop.ts:39,44`; `src/app/layout.tsx:9`; `src/lib/data/mock.ts:48` | Map embed empty; kids sizes, measurement list, fonts and kids category photo are placeholders | Client to supply |
| L-9 | Code | CONFIRMED | `npm run lint` | 47 warnings (`<img>`, unused imports), 0 errors | Clean up |
| L-10 | Performance | CONFIRMED | live `curl` | About 0.5 s of each page load is network and TLS to the EU server (server time about 0.2 s) | CDN, e.g. Cloudflare (then `TRUSTED_PROXIES=2`) |

### Checked and found correct (no finding)

- **Server-side pricing.** Prices, sale prices, variant prices, stitching, coupon and shipping are recalculated in `src/lib/checkout.ts`, and the browser sends no prices (`src/lib/validation.ts:20`).
- **Payment verification.**
  - Razorpay signature: HMAC compared in constant time (`src/lib/razorpay.ts:23`).
  - Webhook: the signature and the amount are checked (`src/app/api/webhooks/razorpay/route.ts:14,30`).
  - Duplicate and parallel webhooks are covered by tests.
- **No paid status without payment.** No admin transition goes to `paid` (`src/lib/admin/orderStatus.ts:7`), and test payments cannot run in production.
- **No charge without an order.** The order is saved before the Razorpay order is created, and the amount comes from the saved order (`pay/actions.ts:50`).
- **Access to orders (IDOR).**
  - Another browser gets 404 for the success page and invoice.
  - A signed-in customer gets 404 for someone else's order.
  - A customer calling an admin API gets 401.
  - A customer opening `/admin` is sent to the admin login.
- **Two buyers, one last item.** Holds plus the serialized write cover it (tested in the remediation suite).
- **Authentication.** Wrong password messages work for customers and admins, logout works, and old sessions end on a password change. The server rejects a bad phone number with 400.
- **Responsive and visual.** No horizontal overflow at 360, 390, 768 or 1366 px on 23 pages. No broken images, alt text everywhere, one `<h1>` per page, correct 404s, no page slower than 3 s locally, no colour-contrast failures.
- **Secrets.** None found in the git history, none in the client bundle (5 secret values checked against 138 client files), and `.env*` is git-ignored.
- **Headers.** CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy and Permissions-Policy are set on the live site. No CORS is opened.
- **Debug code.** Only 2 intentional startup log lines.

---

## 6. Unfinished and missing features

- **TODOs:**
  - invoice GST breakup (`invoice/[orderId]/page.tsx:11`);
  - map embed (`contact/page.tsx:161`, `site.ts:25`);
  - kids sizes and measurement fields (`config/shop.ts:39,44`);
  - category photos (`CategoryCircles.tsx:17`);
  - fonts (`app/layout.tsx:9`).
- **Placeholder data:** catalogue prices and stock, and the Kids category photo (Unsplash).
- **Missing:**
  - wishlist;
  - return/refund requests;
  - refund API (refunds are manual in Razorpay; the admin is told);
  - analytics, error monitoring, uptime alerts;
  - admin password change;
  - admin sub-roles.
- **Not done yet:** WhatsApp (Meta setup and template approval); email from your own domain (currently a gmail.com sender via Brevo).

---

## 7. What could not be tested, and what is needed

| Not tested | Needed |
|---|---|
| Real Razorpay flow (success, failure, cancel, webhook delay) and axios 1.23 with Razorpay | Razorpay **test** keys and webhook secret, plus a public URL for the webhook |
| COD flow end to end | Permission to switch COD on in a test environment |
| WhatsApp messages | Meta Business setup and approved templates |
| Email content in a real inbox per event (only the test email was checked live) | OK to send test orders to a mailbox you choose |
| Image upload in admin | A separate Cloudinary test folder or account (the local keys are the real account) |
| Live COD setting and DB backup status | Coolify access (or a screenshot) |
| Filters, sorting and pagination in the browser; Safari and Firefox | More time, or the browsers available |
| Core Web Vitals on the live site | Real domain (and CDN decision) |
| Load and concurrency on the live database | A staging copy of the database |

---

## 8. Fix plan

**Before launch**
1. H-1 and H-2 (small code fixes), then commit and deploy the remediation.
2. C-1: Razorpay test → live, webhook, COD decision.
3. H-3 (real prices and stock), H-4 (backups and a test restore), H-6 (domain, then rebuild).
4. H-5 and M-5: accountant review of the invoice and numbering.
5. M-1 double-submit guard (S).

**First week**
- M-7 error monitoring and an uptime check.
- M-8 admin password change.
- M-9 keep the checkout details on Back.
- M-6 coupon preview.
- L-1 to L-7.
- `npm audit fix` follow-ups.

**Later**
- M-3 data layout for volume.
- M-2 Redis rate limits.
- M-4 Next 16.
- CDN (L-10), wishlist, returns flow, analytics.

---

## 9. Launch checklist

- [ ] H-1 and H-2 fixed, all tests green (file store and PG 17), remediation committed, Coolify redeployed
- [ ] Every admin signs in again; the bootstrap admin password changed
- [ ] Domain DNS → 2.31.76.33, HTTPS issued, `NEXT_PUBLIC_SITE_URL` set, rebuild
- [ ] Razorpay test keys → full test order (pay, cancel, failure) → webhook seen → live keys
- [ ] COD on or off decided
- [ ] Real prices, sale prices and stock for every product
- [ ] Database backups scheduled and a restore tested
- [ ] Invoice reviewed by the accountant
- [ ] Policies (privacy, terms, refund, shipping) checked by the client and, ideally, a professional
- [ ] Uptime monitor on `/api/health`, and error monitoring
- [ ] One full customer and admin journey on the live domain
- [ ] Brevo: authenticate the domain and send from `orders@<domain>`

---

## 10. Questions for you

1. Should COD be available at launch? If so, what fee and what maximum order value?
2. Are product prices **GST-inclusive**? Which HSN codes and rates apply? (Needed for H-5.)
3. Does the accountant need a separate invoice number series per financial year? (M-5)
4. Can Coolify database backups go to S3-compatible storage? Which provider?
5. Is error monitoring (for example, Sentry's free tier) acceptable?
6. Should there be more than one admin role (for example, staff who can't see reports or manage admins)?
7. Is a wishlist or a returns-request page wanted, or is WhatsApp enough?
