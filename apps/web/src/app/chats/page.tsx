import Link from "next/link";
import { redirect } from "next/navigation";
import { loadGuestProfile } from "@/lib/profiles";
import { failOnDbError } from "@/lib/supabase/db-failure";
import { createClient } from "@/lib/supabase/server";

type GuestConversation = {
  id: string;
  status: string;
  property_unit_id: string | null;
  created_at: string;
};

type PublicUnit = { id: string; name: string; property_name: string };

export default async function ChatsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login?next=/chats");
  }

  const guest = await loadGuestProfile(supabase, user.id);
  if (!guest) {
    return (
      <main>
        <h1>My chats</h1>
        <p>No chats yet.</p>
      </main>
    );
  }

  // The guest_id filter keeps the threads of the caller's own tenant (as a host) out.
  const { data, error, status } = await supabase
    .from("conversation")
    .select("id, status, property_unit_id, created_at")
    .eq("guest_id", guest.id)
    .order("created_at", { ascending: false });
  if (error) {
    return failOnDbError({ status, error }, "Could not load chats");
  }
  const conversations = data as GuestConversation[];

  const rows = await Promise.all(
    conversations.map(async (conversation) => {
      if (!conversation.property_unit_id) {
        return { conversation, unit: null };
      }
      const { data: units } = await supabase.rpc("get_public_unit", {
        unit_id: conversation.property_unit_id,
      });
      return { conversation, unit: (units as PublicUnit[] | null)?.[0] ?? null };
    }),
  );

  return (
    <main>
      <h1>My chats</h1>
      {rows.length > 0 ? (
        <ul>
          {rows.map(({ conversation, unit }) => (
            <li key={conversation.id}>
              {unit ? (
                <Link href={`/stay/${unit.id}`}>
                  {unit.property_name}, {unit.name}
                </Link>
              ) : (
                <span>Unit no longer listed</span>
              )}{" "}
              ({conversation.status})
            </li>
          ))}
        </ul>
      ) : (
        <p>No chats yet.</p>
      )}
    </main>
  );
}
