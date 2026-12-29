# Cashfree: sandbox testing and going live

The shop takes online payments through **Cashfree Payments**. The server uses the official SDK `cashfree-pg` 6.0.6, which calls API version 2026-01-01; the browser uses Cashfree's checkout script. Cash on delivery works as before.

Source: Cashfree's documentation, read on 29 December 2026 (cashfree.com/docs).

---

## 1. Sandbox test keys

1. Sign up or log in at **merchant.cashfree.com**, and switch the dashboard to **Test / Sandbox** mode (the toggle at the top).
2. Go to **Payment Gateway → Developers → API Keys** and generate (or view) the sandbox **App ID** and **Secret Key**.
3. Never paste the secret key in chat or in the code. It goes only into Coolify.

## 2. Environment variables in Coolify (the app → Environment Variables)

| Name | Value | Notes |
|---|---|---|
| `CASHFREE_APP_ID` | sandbox App ID | runtime |
| `CASHFREE_SECRET_KEY` | sandbox Secret Key | runtime; **never** a build variable |
| `CASHFREE_ENV` | `sandbox` | `production` only with live keys. Anything else switches online payment off |

**Redeploy** after saving. The pay page then shows "Pay online".

## 3. Webhook

1. Dashboard (sandbox) → **Payment Gateway → Developers → Webhooks → Add Webhook Endpoint**.
2. Fill it in:
   - URL: `https://<your site>/api/webhooks/cashfree`. Today that is the sslip address: `https://xz5gfahxtpoy8yyjexi0mqpb.2.31.76.33.sslip.io/api/webhooks/cashfree`
   - Webhook version: the newest offered (2026-01-01). The shop only reads the order id from it and then asks Cashfree, so any version works.
   - Events: **Success Payment**, **Failed Payment**, **User Dropped Payment**.
3. Press **Test**. The shop answers 400 to Cashfree's test message if the signature doesn't match the secret key. If that happens, check `CASHFREE_SECRET_KEY`.
4. Cashfree allows 5 webhook URL changes per 24 hours.

There is **no separate webhook secret**: Cashfree signs webhooks with the same Secret Key.

## 4. Test payments (sandbox; no real money)

Place an order on the site, choose **Pay online**, and in Cashfree's window use the following.

| Test | How | Expected in the shop |
|---|---|---|
| **Success, UPI** | UPI ID `testsuccess@gocash` | "Order confirmed" page; Admin → Orders shows Paid, with the Cashfree payment id; confirmation email |
| **Success, card** | Card `4576 2389 1277 1450` (Visa), expiry `03/28`, CVV `123`, name `Test`, OTP `111000` | Same as above |
| **Failure** | UPI ID `testfailure@gocash` | "The payment wasn't completed. You can try again."; order stays unpaid; Admin shows "payment failed"; trying again works |
| **Cancel** | Open the window and close it (×), or UPI `testuserdropped@gocash` | Order stays unpaid; can pay again |
| **Browser closed midway** | Pay with `testsuccess@gocash`, then close the tab before it returns | Within about 5 minutes (webhook or re-check) the order shows Paid |
| **Net banking** | "TEST Bank", code `3333` | Success |

The test card list doesn't say which cards succeed or fail; use the UPI IDs for a sure failure.

**While `CASHFREE_ENV=sandbox`:** every admin page shows an amber "Cashfree is in SANDBOX (test) mode" warning, the pay page tells customers that online payments are tests, and each order paid in sandbox has a red **TEST – no money** label in Orders, on the order page and in Dispatch. Never dispatch those orders. The label stays on the order after you switch to production, so old test orders remain recognisable.

## 5. Removing test orders and restoring stock

Do this in the shop admin, not in the database.

1. **Unpaid test orders** close by themselves after 24 hours (their stock was never taken). You can also cancel them: Admin → Orders → the order → status **Cancelled**.
2. **Paid test orders:** Admin → Orders → the order → status **Cancelled**.
   - The items go back into stock automatically (you'll see "The items were added back to stock").
   - A sandbox payment needs no refund: it isn't real money.
3. Check **Admin → Inventory**: the numbers should be back to what they were.
4. Coupons used in tests keep their usage count. If that matters, edit the coupon (Admin → Coupons) and lower its limit or create a fresh code.
5. Before going live, **switch `CASHFREE_ENV` to `production` with the production keys**. Sandbox orders can't be paid in production, and vice versa.

## 6. Before going live (Cashfree's requirements)

- [ ] **Account activation:** Cashfree's onboarding team completes **KYC** (business PAN, owner's PAN and Aadhaar, GST certificate, bank account with a cancelled cheque) and **website verification**. There is no separate technical certification.
- [ ] **Domain whitelisting:** Dashboard → **Developers → Whitelisting → Add New → Website URL**.
  - Only `https://` URLs are accepted, not the sandbox address. Use the real domain.
  - Review takes up to 24 hours. Checkout in production works only from a whitelisted domain.
- [ ] **Website pages Cashfree checks:** Contact Us, Terms and Conditions, Refunds and Cancellations, and products shown with prices in INR. The shop already has these (`/contact`, `/policies/terms`, `/policies/return-refund`), plus shipping and privacy.
- [ ] **Production keys:** Dashboard (Live mode) → Developers → API Keys. Set `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY` and `CASHFREE_ENV=production` in Coolify, then redeploy.
- [ ] **Production webhook:** the same URL on the real domain, the same three events (Live mode has its own webhook settings).
- [ ] **IP whitelisting (optional):** new keys may have it on. Order creation and status checks work from any IP, so it only matters for refunds and splits through the API, which the shop doesn't use.
- [ ] **One real low-value payment** (e.g. ₹1 product), then cancel it in Admin and refund it in the Cashfree dashboard.

## 7. How it works (for the developer)

**Pay online:**
1. The server re-checks that the stock and coupon are still free (holding them for 20 minutes).
2. It creates a Cashfree order: id `AMRxxxx_<12 hex>` (a further try adds `_2`, `_3`); amount = our saved total in rupees; expiry in 20 minutes; tag `shop_order` = our order id.
3. The browser opens the Cashfree popup with the `payment_session_id`.

**Paid** only when Cashfree's own Get Order says **PAID**, the id, shop order, amount and INR all match, and there is a SUCCESS payment of that amount (`confirmFromCashfree` in `src/lib/payments.ts`). This runs:
- after the popup closes;
- when the customer comes back;
- on the webhook;
- every 5 minutes for unpaid orders.

**Safety rules:**
- An ACTIVE Cashfree order is reused; a new one is made only after it EXPIRED or was TERMINATED.
- Choosing cash on delivery first terminates any open Cashfree order.
- A second successful payment (on another attempt) is noted on the order and reported, so it can be refunded.
