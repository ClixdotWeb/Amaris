import Link from "next/link";
import { db } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { readVerifyToken } from "@/lib/customer/tokens";

export const metadata = { title: "Confirm email", referrer: "no-referrer" as const };

/**
 * The link from the sign-up email. It only counts when opened by someone signed in to that account (the account
 * layout asks for that), so a mail scanner opening the link can't confirm an account somebody else made.
 */
export default async function VerifyPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  const user = await getUser();
  const t = readVerifyToken(token);
  const ok = !!user && !!t && t.id === user.id && t.email === user.email;
  if (ok) await db.accounts.markVerified(user.id);
  return (
    <section className="card p-8 text-center">
      <p>{ok ? "Thank you, your email is confirmed." : "This link isn't for the account you are signed in to, or it has expired. Log in, then open the link in the email again."}</p>
      <Link href="/account/orders" className="btn-primary mt-5">My orders</Link>
    </section>
  );
}
