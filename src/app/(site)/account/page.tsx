import { redirect } from "next/navigation";
import { getAuthContext } from "@/lib/auth/guards";
import { getMyProfile } from "@/lib/account-data";
import { ProfileForm } from "@/components/account/profile-form";
import { getLocaleT } from "@/lib/locale-server";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
  const { userId, email } = await getAuthContext();
  if (!userId) redirect("/login?next=/account");
  const [{ t }, profile] = await Promise.all([getLocaleT(), getMyProfile()]);

  return (
    <div className="card-surface p-6 sm:p-8">
      <h2 className="mb-1.5 font-display text-xl font-semibold text-navy-950 dark:text-parchment-50">
        {t("acc.profileTitle")}
      </h2>
      <p className="mb-6 text-sm text-muted">{t("acc.profileDesc")}</p>
      <ProfileForm
        email={email ?? ""}
        fullName={profile?.full_name ?? ""}
        phone={profile?.phone ?? ""}
      />
    </div>
  );
}
