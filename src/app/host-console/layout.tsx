import { notFound } from "next/navigation";
import { AdminShell } from "@/components/admin/admin-shell";
import { getAuthContext } from "@/lib/auth-context";

export const dynamic = "force-dynamic";

/**
 * Hidden host console. This layout is a hard gate: any visitor who is not a
 * verified, non-suspended admin receives a 404 — the console never reveals
 * its own existence. The middleware performs the same check first, so an
 * unauthorized request never even renders this tree.
 */
export default async function HostConsoleLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { isAdmin, profile, email } = await getAuthContext();
  if (!isAdmin || !profile) notFound();

  return (
    <AdminShell adminName={profile.full_name || email || "Administrator"}>
      {children}
    </AdminShell>
  );
}
