import { NextResponse } from "next/server";
import { CUSTOMER_COOKIE, ORDERS_COOKIE } from "@/lib/customer/tokens";

/** POST-only so a link prefetch can't log the user out. Use a <form method="post" action="/auth/signout">. */
export async function POST() {
  // A relative redirect: behind a proxy, request.url has the app's inside address
  const res = new NextResponse(null, { status: 303, headers: { Location: "/" } });
  res.cookies.delete(CUSTOMER_COOKIE);
  res.cookies.delete(ORDERS_COOKIE);
  return res;
}
