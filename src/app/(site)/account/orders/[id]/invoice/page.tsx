import { notFound } from "next/navigation";
import { Invoice } from "@/components/store/invoice";
import { getMyOrder } from "@/lib/account-data";
import { getSiteContent } from "@/lib/data";

export const dynamic = "force-dynamic";

export default async function InvoicePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const data = await getMyOrder(id);
  if (!data) notFound();
  const contact = await getSiteContent("contact_info");

  return (
    <Invoice
      order={data}
      contact={contact}
    />
  );
}
