import { PageHeader } from "@/components/admin/page-header";
import { getLocaleT } from "@/lib/locale-server";
import { CustomersTable } from "@/components/admin/customers-table";
import { getAllCustomers } from "@/lib/admin-data";
import { requireAdmin } from "@/lib/auth/guards";

export const dynamic = "force-dynamic";

export default async function AdminCustomersPage() {
  const [customers, { t }] = await Promise.all([getAllCustomers(), getLocaleT()]);
  const { userId } = await requireAdmin();

  return (
    <div>
      <PageHeader
        title={t("adm.customers")}
        description={t("adm.customersDesc")}
      />
      <CustomersTable customers={customers} currentUserId={userId} />
    </div>
  );
}
