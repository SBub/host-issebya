import { beforeEach, describe, expect, it, vi } from "vitest";
import { queueKbReviewEmails, queueKbReviewEmailsRpc } from "@/outbox/kb-review-email";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ createAdminClient: () => ({ rpc }) }));

const run = () => queueKbReviewEmails({ queue: queueKbReviewEmailsRpc });

describe("queueKbReviewEmails", () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it("returns how many emails the database queued", async () => {
    rpc.mockResolvedValueOnce({ data: 3, error: null });
    await expect(run()).resolves.toEqual({ queued: 3 });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("queue_kb_review_emails");
  });

  it("rejects on a database error so the step retries", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    await expect(run()).rejects.toThrow("[outbox] queue_kb_review_emails failed: boom");
  });
});
