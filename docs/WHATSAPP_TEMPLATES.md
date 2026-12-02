# WhatsApp templates

Submit each one in Meta → WhatsApp Manager → **Message templates → Create**. Type the name exactly as in the heading,
language **English**, no header, no footer. Copy the text in the box as the body, then fill in the sample values
Meta asks for (listed under each). If Meta changes a text, keep the same name and the same number of variables.

If the language is saved as "English (US)", set `WHATSAPP_TEMPLATE_LANGUAGE=en_US`.

## amaris_order_confirmed
Category: **Utility**
```
Hi {{1}}, thank you for your order {{2}} at Amaris Boutique. We have received your payment of {{3}}.
View your order: {{4}}
We will message you when it is sent.
```
Samples: Anu / AMR1001 / ₹2,718 / https://your-domain.com/order/success/1

## amaris_cod_confirm
Category: **Utility**. Buttons: two **Quick reply** (custom) buttons, in this order: `YES` and `NO`
```
Hi {{1}}, we received your cash on delivery order {{2}} for {{3}} at Amaris Boutique.
Reply YES to confirm or NO to cancel this order.
```
Samples: Anu / AMR1001 / ₹2,758

## amaris_payment_failed
Category: **Utility**
```
Hi {{1}}, the payment for your Amaris Boutique order {{2}} ({{3}}) was not completed.
Pay here: {{4}}
If money was taken from your account, please contact us before paying again.
```
Samples: Anu / AMR1001 / ₹2,718 / https://your-domain.com/checkout/pay/1

## amaris_order_shipped
Category: **Utility**
```
Hi {{1}}, your Amaris Boutique order {{2}} has been sent by {{3}}. Consignment number: {{4}}
Track it: {{5}}
Thank you for shopping with us.
```
Samples: Anu / AMR1001 / India Post / EL123456789IN / https://your-domain.com/track-order?order=AMR1001

## amaris_out_for_delivery
Category: **Utility**
```
Hi {{1}}, your Amaris Boutique order {{2}} is out for delivery today. {{3}} Please keep your phone with you.
```
Samples: Anu / AMR1001 / Please keep ₹2,758 ready.

## amaris_order_delivered
Category: **Utility** (Meta may move it to Marketing because it asks for a review)
```
Hi {{1}}, your Amaris Boutique order {{2}} has been delivered. We hope you love it.
Leave a review: {{3}}
Thank you for shopping with us.
```
Samples: Anu / AMR1001 / https://your-domain.com/product/silk-saree

## amaris_order_cancelled
Category: **Utility**
```
Hi {{1}}, your Amaris Boutique order {{2}} has been cancelled. {{3}} Questions? Call +91 8547572576.
```
Samples: Anu / AMR1001 / Your refund will go to the account you paid from.

## amaris_order_refunded
Category: **Utility**
```
Hi {{1}}, your Amaris Boutique order {{2}} is marked as refunded. {{3}} Questions? Call +91 8547572576.
```
Samples: Anu / AMR1001 / The amount goes to the account you paid from, usually within 5 to 7 working days.

## amaris_cart_reminder
Category: **Marketing**
```
Hi {{1}}, you left {{2}} in your cart at Amaris Boutique.
Open your cart: {{3}}
Reply STOP to stop these messages.
```
Samples: Anu / Silk Saree and 1 more / https://your-domain.com/cart

## amaris_admin_new_order
Category: **Utility**. Goes to the shop's own number; also used by "Send test WhatsApp".
```
New order {{1}} from {{2}} for {{3}}. Payment: {{4}}.
Open: {{5}}
This is an alert from the Amaris Boutique website.
```
Samples: AMR1001 / Anu Mathew / ₹2,718 / Paid online / https://your-domain.com/admin
