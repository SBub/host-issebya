import Link from "next/link";
import { redirect } from "next/navigation";
import { ownsTenant } from "@/lib/profiles";
import { createClient } from "@/lib/supabase/server";
import { ListPropertyForm } from "@/app/host/start/list-property-form";

export default async function HostStartPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?next=/host/start");
  }

  if (await ownsTenant(supabase, user.id)) {
    return (
      <main>
        <h1>List your property</h1>
        <p>
          You already have a host profile. <Link href="/dashboard">Go to your dashboard</Link>
        </p>
      </main>
    );
  }

  return (
    <main>
      <h1>List your property</h1>
      <ListPropertyForm />
    </main>
  );
}
