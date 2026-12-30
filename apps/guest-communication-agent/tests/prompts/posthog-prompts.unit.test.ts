import { describe, expect, it, vi } from "vitest";
import { compilePrompt, createPromptLoader } from "@/prompts/posthog-prompts";

const ENV = { POSTHOG_PROMPTS_KEY: "phs_test", POSTHOG_PROJECT_ID: "123" };

function answer(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

const V1 = { name: "judge-groundedness", version: 1, prompt: "Judge v1.", config: null };

describe("createPromptLoader", () => {
  it("fetches the prompt at the production label with the secret key", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      answer(V1),
    );
    const load = createPromptLoader({ env: ENV, fetchImpl: fetchImpl as typeof fetch });
    await expect(load("judge-groundedness")).resolves.toEqual({
      name: "judge-groundedness",
      version: 1,
      text: "Judge v1.",
      config: {},
    });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe(
      "https://eu.posthog.com/api/environments/123/llm_prompts/name/judge-groundedness/?label=production",
    );
    expect(init?.headers).toEqual({ Authorization: "Bearer phs_test" });
  });

  it("uses POSTHOG_PROMPT_LABEL, so staging can run a version before production", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request) => answer(V1));
    const load = createPromptLoader({
      env: { ...ENV, POSTHOG_PROMPT_LABEL: "staging" },
      fetchImpl: fetchImpl as typeof fetch,
    });
    await load("judge-groundedness");
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain("?label=staging");
  });

  it("serves the cache for five minutes, then fetches again", async () => {
    let clock = 0;
    const fetchImpl = vi.fn(async () => answer(V1));
    const load = createPromptLoader({
      env: ENV,
      fetchImpl: fetchImpl as typeof fetch,
      now: () => clock,
    });
    await load("judge-groundedness");
    clock = 4 * 60 * 1000;
    await load("judge-groundedness");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    clock = 6 * 60 * 1000;
    await load("judge-groundedness");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("keeps the last good version when a refetch fails", async () => {
    let clock = 0;
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(answer(V1))
      .mockResolvedValueOnce(answer({ detail: "down" }, 503));
    const warn = vi.fn();
    const load = createPromptLoader({ env: ENV, fetchImpl, now: () => clock, warn });
    await load("judge-groundedness");
    clock = 10 * 60 * 1000;
    await expect(load("judge-groundedness")).resolves.toMatchObject({ version: 1 });
    expect(warn).toHaveBeenCalledOnce();
  });

  it("throws when nothing is cached and the fetch fails, so the step retries", async () => {
    const fetchImpl = vi.fn(async () => answer({ detail: "not found" }, 404));
    const load = createPromptLoader({ env: ENV, fetchImpl: fetchImpl as typeof fetch });
    await expect(load("judge-groundedness")).rejects.toThrow(/404/);
  });

  it("throws without a key and never calls PostHog", async () => {
    const fetchImpl = vi.fn();
    const load = createPromptLoader({ env: { POSTHOG_PROJECT_ID: "123" }, fetchImpl });
    await expect(load("judge-groundedness")).rejects.toThrow(/POSTHOG_PROMPTS_KEY/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("compilePrompt", () => {
  it("fills every variable and leaves braces in the values alone", () => {
    expect(compilePrompt("Hi {{ name }}, {{facts}}", { name: "Ana", facts: "{{not a var}}" })).toBe(
      "Hi Ana, {{not a var}}",
    );
  });

  it("throws on a variable without a value", () => {
    expect(() => compilePrompt("Hi {{name}}", {})).toThrow(/\{\{name\}\}/);
  });
});
