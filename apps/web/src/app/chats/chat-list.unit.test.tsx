import { Theme } from "@radix-ui/themes";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChatRow } from "@/lib/guest-chats";
import { ChatList } from "@/app/chats/chat-list";

// The list both the guest's /chats and the host's inbox render: everything that differs is a prop.

const PLAIN: ChatRow = {
  id: "c1",
  name: "Sea View",
  letter: "S",
  lastAt: "2026-12-20T10:00:00Z",
  preview: "Guest: Hi",
};
const MARKED: ChatRow = {
  ...PLAIN,
  id: "c2",
  name: "Loft",
  badge: "Needs your answer",
  caption: "Tenant A",
};

function render(rows: ChatRow[], activeId?: string): string {
  return renderToStaticMarkup(
    <Theme>
      <ChatList
        rows={rows}
        activeId={activeId}
        title="Some title"
        emptyText="Nothing here."
        hrefFor={(id) => `/somewhere/${id}`}
      />
    </Theme>,
  );
}

const items = (html: string) => html.match(/<li>.*?<\/li>/g) ?? [];

describe("ChatList", () => {
  it("links each row through hrefFor and marks only the active one", () => {
    const html = render([PLAIN, MARKED], "c2");
    expect(html.match(/href="[^"]*"/g)).toEqual(['href="/somewhere/c1"', 'href="/somewhere/c2"']);
    const [first, second] = items(html);
    expect(first).not.toContain("aria-current");
    expect(second).toContain('aria-current="page"');
  });

  it("shows a badge and a caption only on the rows that have them", () => {
    const [plain, marked] = items(render([PLAIN, MARKED]));
    expect(plain).not.toContain("rt-Badge");
    expect(plain).not.toContain("Tenant A");
    expect(marked).toContain("Needs your answer");
    expect(marked).toContain("Tenant A");
  });

  it("takes its title and empty text from props", () => {
    expect(render([PLAIN])).toMatch(/<h1[^>]*>Some title<\/h1>/);
    expect(render([PLAIN])).not.toContain("Nothing here.");
    expect(render([])).toContain("Nothing here.");
  });
});
