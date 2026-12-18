import { describe, expect, it } from "vitest";
import { injectProviderExclusions, openRouterCostUsd } from "@/lib/openrouter";

function injected(
  body: Record<string, unknown>,
  requireParameters = false,
): Record<string, unknown> {
  const init = injectProviderExclusions(
    { method: "POST", body: JSON.stringify(body) },
    requireParameters,
  );
  return JSON.parse(init?.body as string);
}

describe("injectProviderExclusions", () => {
  it("keeps the StreamLake exclusion and requests usage accounting", () => {
    const body = injected({ model: "m", provider: { ignore: ["other"] }, usage: { foo: 1 } });
    expect(body.provider).toEqual({ ignore: ["other", "streamlake"] });
    expect(body.usage).toEqual({ foo: 1, include: true });
    expect(body.model).toBe("m");
  });

  it("does not require every request parameter by default (issue #228)", () => {
    expect(injected({ model: "m" }).provider).toEqual({ ignore: ["streamlake"] });
    expect(injected({ model: "m", provider: { order: ["a", "b"] } }).provider).toEqual({
      order: ["a", "b"],
      ignore: ["streamlake"],
    });
  });

  it("requires every request parameter for the tool-choice client and keeps the other provider fields", () => {
    const body = injected({ model: "m", usage: { foo: 1 } }, true);
    expect(body.usage).toEqual({ foo: 1, include: true });
    expect(body.provider).toEqual({
      ignore: ["streamlake"],
      require_parameters: true,
    });
    expect(injected({ model: "m", provider: { order: ["a", "b"] } }, true).provider).toEqual({
      order: ["a", "b"],
      ignore: ["streamlake"],
      require_parameters: true,
    });
  });

  it("adds usage accounting to a body without one", () => {
    expect(injected({ model: "m" }).usage).toEqual({ include: true });
  });

  it("leaves a non-JSON body alone", () => {
    const init = { method: "POST", body: "not json" };
    expect(injectProviderExclusions(init, true)).toBe(init);
  });
});

describe("openRouterCostUsd", () => {
  it("reads usage.cost", () => {
    expect(openRouterCostUsd({ usage: { cost: 0.00042, total_tokens: 10 } })).toBe(0.00042);
    expect(openRouterCostUsd({ usage: { cost: 0 } })).toBe(0);
  });

  it.each([
    ["no body", undefined],
    ["no usage", {}],
    ["no cost", { usage: { total_tokens: 10 } }],
    ["a negative cost", { usage: { cost: -1 } }],
    ["a string cost", { usage: { cost: "0.1" } }],
    ["a non-finite cost", { usage: { cost: Number.POSITIVE_INFINITY } }],
  ])("is null for %s", (_label, body) => {
    expect(openRouterCostUsd(body)).toBeNull();
  });
});
