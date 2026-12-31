import Link from "next/link";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { BooksTable } from "@/components/admin/books-table";
import { getAdminBooks, type AdminBookTab } from "@/lib/admin-data";
import { ADMIN_PATH } from "@/lib/defaults";
import { getLocaleT } from "@/lib/locale-server";

export const dynamic = "force-dynamic";

const TABS: AdminBookTab[] = ["active", "hidden", "deleted"];

export default async function AdminBooksPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; page?: string }>;
}) {
  const params = await searchParams;
  const tab = TABS.includes(params.tab as AdminBookTab) ? (params.tab as AdminBookTab) : "active";
  const q = (params.q ?? "").slice(0, 100);
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);

  const [result, { t }] = await Promise.all([getAdminBooks({ tab, q, page }), getLocaleT()]);

  return (
    <div>
      <PageHeader
        title={t("adm.books")}
        description={t("adm.booksDesc")}
        action={
          <Link prefetch={false} href={`${ADMIN_PATH}/books/new`} className="btn-primary">
            <Plus className="h-4 w-4" strokeWidth={1.75} />
            {t("adm.addBook")}
          </Link>
        }
      />
      <BooksTable {...result} tab={tab} q={q} />
    </div>
  );
}
