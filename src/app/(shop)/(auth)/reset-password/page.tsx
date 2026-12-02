import Link from "next/link";
import { AuthCard, AuthForm } from "../AuthForm";
import { updatePassword } from "../actions";

export const metadata = { title: "Set new password", referrer: "no-referrer" as const };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <AuthCard title="Set a new password">
      {token ? (
        <AuthForm
          action={updatePassword}
          hidden={{ token }}
          submitLabel="Update password"
          fields={[{ name: "password", label: "New password (min 8 characters)", type: "password", autoComplete: "new-password" }]}
        />
      ) : (
        <p className="text-center text-sm">
          Open the link in your email, or <Link href="/forgot-password" className="text-maroon underline underline-offset-4">ask for a new one</Link>.
        </p>
      )}
    </AuthCard>
  );
}
