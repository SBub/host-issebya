import { Theme } from "@radix-ui/themes";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { InboxQuestion } from "@/lib/inbox";

// The list renders from props on the server (the markup moved from the inbox page without
// regression). The interactive paths (a teammate closes a drafted question, a failed Dismiss) are
// covered in inbox-live-refresh.dom.test.tsx.

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("@/app/dashboard/inbox/actions", () => ({
  answerQuestionAction: vi.fn(),
  dismissQuestionAction: vi.fn(),
}));

const { InboxLiveRefresh } = await import("@/app/dashboard/inbox/inbox-live-refresh");

// 3 hours after every question's created_at.
const LOADED_AT = "2026-12-14T13:00:00Z";

function question(id: string, text: string): InboxQuestion {
  return {
    id,
    tenant_id: "00000000-0000-0000-0000-00000000000a",
    tenant_name: "Tenant A",
    conversation_id: "00000000-0000-0000-0004-00000000000a",
    property_id: "00000000-0000-0000-0001-00000000000a",
    property_unit_id: "00000000-0000-0000-0002-00000000000a",
    unit_name: "Unit A",
    guest_message: `Guest: ${text}`,
    question: text,
    created_at: "2026-12-14T10:00:00Z",
    context: [{ role: "guest", content: `Guest: ${text}`, created_at: "2026-12-14T10:00:00Z" }],
  };
}

describe("InboxLiveRefresh", () => {
  it("renders one open card per question with Send answer and Dismiss, no note", () => {
    const html = renderToStaticMarkup(
      <Theme>
        <InboxLiveRefresh
          questions={[
            question("00000000-0000-0000-0008-0000000000c1", "Is there a sauna?"),
            question("00000000-0000-0000-0008-0000000000c2", "Is there a lift?"),
          ]}
          showTenantName={false}
          loadedAt={LOADED_AT}
        />
      </Theme>,
    );
    expect(html.match(/<article[\s>]/g)).toHaveLength(2);
    expect(html).toContain("Is there a sauna?");
    expect(html).toContain("Is there a lift?");
    expect(html.match(/Send answer/g)).toHaveLength(2);
    expect(html.match(/Dismiss/g)).toHaveLength(2);
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain("Remove");
    expect(html).not.toContain("Tenant A");
    expect(html).not.toContain("No open questions.");
  });

  it("shows how long each open question has waited, next to its unchanged time", () => {
    const html = renderToStaticMarkup(
      <Theme>
        <InboxLiveRefresh
          questions={[question("00000000-0000-0000-0008-0000000000c1", "Is there a sauna?")]}
          showTenantName={false}
          loadedAt={LOADED_AT}
        />
      </Theme>,
    );
    expect(html).toContain("waiting 3 hours");
    expect(html).toMatch(/<time[^>]*>14 Dec 2026, 10:00 UTC<\/time>/);
  });

  it("shows the tenant name when asked", () => {
    const html = renderToStaticMarkup(
      <Theme>
        <InboxLiveRefresh
          questions={[question("00000000-0000-0000-0008-0000000000c1", "Is there a sauna?")]}
          showTenantName
          loadedAt={LOADED_AT}
        />
      </Theme>,
    );
    expect(html).toContain("Tenant A");
  });

  it("shows the empty state for an empty list", () => {
    const html = renderToStaticMarkup(
      <Theme>
        <InboxLiveRefresh questions={[]} showTenantName={false} loadedAt={LOADED_AT} />
      </Theme>,
    );
    expect(html).toContain("No open questions.");
    expect(html).not.toMatch(/<article[\s>]/);
  });
});
