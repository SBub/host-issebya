import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  queueWaitingQuestionReminders,
  queueWaitingQuestionRemindersRpc,
} from "@/outbox/waiting-questions-reminder";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ createAdminClient: () => ({ rpc }) }));

const run = () => queueWaitingQuestionReminders({ queue: queueWaitingQuestionRemindersRpc });

describe("queueWaitingQuestionReminders", () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it("returns how many reminders the database queued", async () => {
    rpc.mockResolvedValueOnce({ data: 3, error: null });
    await expect(run()).resolves.toEqual({ queued: 3 });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("queue_waiting_question_reminders");
  });

  it("rejects on a database error so the step retries", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    await expect(run()).rejects.toThrow("[outbox] queue_waiting_question_reminders failed: boom");
  });
});
