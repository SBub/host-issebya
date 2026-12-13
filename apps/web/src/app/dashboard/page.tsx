import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createTenant, signOut } from "./actions";

export default async function DashboardPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?next=/dashboard");
  }

  // No tenant filter: RLS returns only the tenants the caller belongs to.
  const { data: tenants, error } = await supabase.from("tenant").select("id, name").order("name");
  if (error) {
    throw new Error(`Could not load tenants: ${error.message}`);
  }

  return (
    <main>
      <h1>Dashboard</h1>
      <p>Logged in as {user.email}</p>
      <form action={signOut}>
        <button type="submit">Sign out</button>
      </form>

      <h2>Your tenants</h2>
      {tenants.length > 0 ? (
        <ul>
          {tenants.map((tenant) => (
            <li key={tenant.id}>{tenant.name}</li>
          ))}
        </ul>
      ) : (
        <form action={createTenant}>
          <p>You have no tenant yet.</p>
          <label>
            Name <input name="name" required maxLength={200} />
          </label>{" "}
          <button type="submit">Create tenant</button>
        </form>
      )}
    </main>
  );
}
