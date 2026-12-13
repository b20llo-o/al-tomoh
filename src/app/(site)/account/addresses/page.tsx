import { AddressManager } from "@/components/account/address-manager";
import { getMyAddresses } from "@/lib/account-data";

export const dynamic = "force-dynamic";

export default async function AddressesPage() {
  return <AddressManager addresses={await getMyAddresses()} />;
}
