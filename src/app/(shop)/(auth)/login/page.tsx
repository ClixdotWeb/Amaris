import Link from "next/link";
import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import { AuthCard, AuthForm } from "../AuthForm";
import { login } from "../actions";

export const metadata = { title: "Login" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  // Already signed in: straight on (only to a page of this shop, never back to login / signup)
  if (await getUser()) redirect(next && /^\/(?!\/)/.test(next) && !next.includes("\\") && !/^\/(login|signup)\b/.test(next) ? next : "/account");
  return (
    <AuthCard title="Welcome back" subtitle="Log in to track orders and check out faster.">
      <AuthForm
        action={login}
        next={next}
        submitLabel="Log in"
        fields={[
          { name: "email", label: "Email", type: "email", autoComplete: "email" },
          { name: "password", label: "Password", type: "password", autoComplete: "current-password" },
        ]}
      />
      <div className="mt-6 flex justify-between text-sm">
        <Link href="/forgot-password" className="text-muted hover:text-maroon">Forgot password?</Link>
        <Link href={`/signup${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="text-maroon underline underline-offset-4">
          Create an account
        </Link>
      </div>
    </AuthCard>
  );
}
