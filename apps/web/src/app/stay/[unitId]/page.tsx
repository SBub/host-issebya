import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/uuid";
import { startChat } from "./actions";

type PublicUnit = {
  id: string;
  name: string;
  property_id: string;
  property_name: string;
  chat_available: boolean;
};

export default async function StayPage({ params }: { params: Promise<{ unitId: string }> }) {
  const { unitId } = await params;
  if (!isUuid(unitId)) {
    notFound();
  }

  const supabase = await createClient();
  const { data: units, error } = await supabase.rpc("get_public_unit", { unit_id: unitId });
  if (error) {
    throw new Error(`Could not load the unit: ${error.message}`);
  }
  const unit = (units as PublicUnit[] | null)?.[0];
  if (!unit) {
    notFound();
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  let conversationId: string | null = null;
  if (user && unit.chat_available) {
    const { data: guest } = await supabase
      .from("guest")
      .select("id")
      .eq("user_id", user.id)
      .maybeSingle();
    if (guest) {
      // The guest_id filter picks the caller's own thread when they are also a host member.
      const { data: conversation } = await supabase
        .from("conversation")
        .select("id")
        .eq("guest_id", guest.id)
        .eq("property_id", unit.property_id)
        .maybeSingle();
      conversationId = conversation?.id ?? null;
    }
  }

  let messages: { id: string; role: string; content: string }[] = [];
  if (conversationId) {
    const { data } = await supabase
      .from("message")
      .select("id, role, content")
      .eq("conversation_id", conversationId)
      .order("created_at");
    messages = data ?? [];
  }

  return (
    <main>
      <h1>{unit.property_name}</h1>
      <p>{unit.name}</p>

      {!unit.chat_available ? null : conversationId ? (
        <section>
          <h2>Your conversation</h2>
          {messages.length > 0 ? (
            <ul>
              {messages.map((message) => (
                <li key={message.id}>
                  {message.role}: {message.content}
                </li>
              ))}
            </ul>
          ) : (
            <p>No messages yet.</p>
          )}
          <textarea disabled aria-label="Message" placeholder="Chat arrives in M1" />
          <button type="button" disabled>
            Send
          </button>
          <p>Chat arrives in M1.</p>
        </section>
      ) : (
        <form action={startChat.bind(null, unit.id)}>
          <button type="submit">Chat with us</button>
        </form>
      )}
    </main>
  );
}
