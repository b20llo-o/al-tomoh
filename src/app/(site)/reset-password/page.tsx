import type { Metadata } from "next";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { LogoMark } from "@/components/brand/logo";
import { getAuthContext } from "@/lib/auth/guards";

export const metadata: Metadata = {
  title: "Reset Password",
  description: "Choose a new password for your Al-Tomoh account.",
  // The reset token is in the URL: never leak it to other sites via Referer.
  referrer: "no-referrer",
  robots: { index: false },
};

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  const { userId } = await getAuthContext();
  return (
    <div className="container-page flex flex-col items-center py-14 sm:py-20">
      <LogoMark className="mb-6 h-14 w-14 animate-scale-in" />
      <div className="w-full max-w-md animate-fade-up">
        <ResetPasswordForm
          token={typeof token === "string" ? token : null}
          signedIn={Boolean(userId)}
        />
      </div>
    </div>
  );
}
