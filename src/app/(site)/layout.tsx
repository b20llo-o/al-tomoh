import { Navbar } from "@/components/layout/navbar";
import { Footer } from "@/components/layout/footer";
import { getSiteContent } from "@/lib/data";
import { getLocale } from "@/lib/locale-server";
import { getSessionUser } from "@/lib/auth/session";

export default async function SiteLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Visitors without a session cookie cost no database lookup at all; a
  // signed-in visitor costs one indexed read.
  const locale = await getLocale();
  const [contact, user] = await Promise.all([
    getSiteContent("contact_info", locale),
    getSessionUser(),
  ]);

  return (
    <>
      <Navbar userEmail={user?.email ?? null} />
      <main className="flex-1">{children}</main>
      <Footer contact={contact} />
    </>
  );
}
