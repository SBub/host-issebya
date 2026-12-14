import { notFound } from "next/navigation";
import { isOwnUnit, loadGuestProfile } from "@/lib/profiles";
import { OWN_PROPERTY_TEXT, stayChatView } from "@/lib/stay-view";
import { createClient } from "@/lib/supabase/server";
import { formatPrice, formatTime, guestsText, unitTypeLabel } from "@/lib/unit-display";
import { isUuid } from "@/lib/uuid";
import { startChat } from "@/app/stay/[unitId]/actions";

type PublicUnit = {
  id: string;
  name: string;
  property_id: string;
  property_name: string;
  chat_available: boolean;
  type: string;
  description: string | null;
  max_guests: number;
  nightly_price_cents: number;
  currency: string;
  check_in_time: string | null;
  check_out_time: string | null;
  amenities: string[];
  house_rules: string | null;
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

  // Members of the unit's tenant never chat on it, so their guest reads are skipped.
  const ownUnit = user ? await isOwnUnit(supabase, unit.id) : false;

  let conversationId: string | null = null;
  if (user && !ownUnit && unit.chat_available) {
    const guest = await loadGuestProfile(supabase, user.id);
    if (guest) {
      // The guest_id filter picks the caller's own thread among those RLS lets them read.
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

  const checkIn = formatTime(unit.check_in_time);
  const checkOut = formatTime(unit.check_out_time);

  const view = stayChatView({
    isOwnUnit: ownUnit,
    chatAvailable: unit.chat_available,
    hasConversation: conversationId !== null,
  });

  return (
    <main>
      <h1>{unit.property_name}</h1>
      <p>{unit.name}</p>
      <p>{`${unitTypeLabel(unit.type)}, ${guestsText(unit.max_guests)}`}</p>
      <p>{`${formatPrice(unit.nightly_price_cents, unit.currency)} per night`}</p>
      {unit.description ? <p>{unit.description}</p> : null}
      {checkIn ? <p>{`Check-in from ${checkIn}`}</p> : null}
      {checkOut ? <p>{`Check-out until ${checkOut}`}</p> : null}
      {unit.amenities.length > 0 ? (
        <section>
          <h2>Amenities</h2>
          <ul>
            {unit.amenities.map((amenity) => (
              <li key={amenity}>{amenity}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {unit.house_rules ? (
        <section>
          <h2>House rules</h2>
          <p>{unit.house_rules}</p>
        </section>
      ) : null}

      {view === "own" ? <p>{OWN_PROPERTY_TEXT}</p> : null}

      {view === "thread" ? (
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
      ) : null}

      {view === "start" ? (
        <form action={startChat.bind(null, unit.id)}>
          <button type="submit">Chat with us</button>
        </form>
      ) : null}
    </main>
  );
}
