/** The payment id to show for an order: Cashfree's, or Razorpay's for orders paid before the switch. */
export const paymentRefOf = (o: { gateway_payment_id?: string | null; razorpay_payment_id?: string | null }) =>
  o.gateway_payment_id ?? o.razorpay_payment_id ?? null;

/** Which dashboard to refund in. */
export const gatewayOf = (o: { gateway_payment_id?: string | null; razorpay_payment_id?: string | null }) =>
  o.gateway_payment_id ? "Cashfree" : o.razorpay_payment_id ? "Razorpay" : "Cashfree";
