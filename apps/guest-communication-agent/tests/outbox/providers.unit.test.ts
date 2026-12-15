import { describe, expect, it, vi } from "vitest";
import {
  assertEmailEnv,
  emailProviderFromEnv,
  resendProvider,
  smtpProvider,
  webAppUrlFromEnv,
} from "@/outbox/providers";

const input = {
  to: ["guest@test.local"],
  subject: "Subject",
  text: "Text",
  html: "<p>Text</p>",
  idempotencyKey: "00000000-0000-0000-000c-000000000001",
};

describe("resendProvider", () => {
  it("sends the idempotency key and returns the Resend id", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ id: "re_123" }), { status: 200 }),
    );
    const provider = resendProvider({
      apiKey: "re_secret",
      from: "Host <host@test.local>",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await expect(provider.send(input)).resolves.toEqual({ providerMessageId: "re_123" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    const headers = init.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe(input.idempotencyKey);
    expect(headers.Authorization).toBe("Bearer re_secret");
    expect(JSON.parse(init.body as string)).toEqual({
      from: "Host <host@test.local>",
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
    });
  });

  it.each([422, 500])("throws on %i without the API key", async (status) => {
    const fetchImpl = vi.fn(async () => new Response("bad request", { status }));
    const provider = resendProvider({
      apiKey: "re_secret",
      from: "Host <host@test.local>",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const error = await provider.send(input).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(`resend ${status}: bad request`);
    expect((error as Error).message).not.toContain("re_secret");
  });
});

describe("smtpProvider", () => {
  it("refuses a non-local host", () => {
    expect(() => smtpProvider({ host: "smtp.example.com", port: 25, from: "a@b" })).toThrow(
      /127\.0\.0\.1 or localhost/,
    );
  });

  it("passes the idempotency key as the message id", async () => {
    const sendMail = vi.fn(async () => ({ messageId: "<key@outbox.local>" }));
    const provider = smtpProvider({
      host: "127.0.0.1",
      port: 54535,
      from: "Host <no-reply@localhost>",
      transport: { sendMail },
    });
    await expect(provider.send(input)).resolves.toEqual({
      providerMessageId: "<key@outbox.local>",
    });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: input.to,
        messageId: `<${input.idempotencyKey}@outbox.local>`,
        headers: { "X-Outbox-Id": input.idempotencyKey },
      }),
    );
  });
});

describe("emailProviderFromEnv", () => {
  it("uses the local SMTP by default", () => {
    expect(() => emailProviderFromEnv({})).not.toThrow();
    expect(webAppUrlFromEnv({})).toBe("http://localhost:3011");
  });

  it("refuses a non-local SMTP_HOST", () => {
    expect(() => emailProviderFromEnv({ SMTP_HOST: "smtp.example.com" })).toThrow();
  });

  it("uses Resend when asked and requires its key and sender", () => {
    expect(() =>
      emailProviderFromEnv({
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "re_secret",
        EMAIL_FROM: "a@b",
      }),
    ).not.toThrow();
    expect(() => emailProviderFromEnv({ EMAIL_PROVIDER: "resend", EMAIL_FROM: "a@b" })).toThrow(
      "Missing environment variable: RESEND_API_KEY",
    );
    expect(() => emailProviderFromEnv({ EMAIL_PROVIDER: "resend", RESEND_API_KEY: "k" })).toThrow(
      "Missing environment variable: EMAIL_FROM",
    );
    expect(() => webAppUrlFromEnv({ EMAIL_PROVIDER: "resend" })).toThrow(
      "Missing environment variable: WEB_APP_URL",
    );
  });

  it("throws on an unknown provider", () => {
    expect(() => emailProviderFromEnv({ EMAIL_PROVIDER: "carrier-pigeon" })).toThrow(
      /Unknown EMAIL_PROVIDER/,
    );
  });
});

describe("production email guard", () => {
  const resend = {
    NODE_ENV: "production",
    EMAIL_PROVIDER: "resend",
    RESEND_API_KEY: "re_secret",
    EMAIL_FROM: "a@b",
    WEB_APP_URL: "https://x",
  };

  it("refuses production without the resend provider", () => {
    expect(() => assertEmailEnv({ NODE_ENV: "production" })).toThrow(
      /EMAIL_PROVIDER must be resend in production/,
    );
    expect(() => assertEmailEnv({ NODE_ENV: "production", EMAIL_PROVIDER: "smtp" })).toThrow(
      /EMAIL_PROVIDER must be resend in production/,
    );
  });

  it("refuses production without the Resend key, never printing a value", () => {
    const error = (() => {
      try {
        assertEmailEnv({ ...resend, RESEND_API_KEY: undefined });
      } catch (caught) {
        return caught as Error;
      }
      return null;
    })();
    expect(error?.message).toBe("Missing environment variable: RESEND_API_KEY");
  });

  it("accepts a full Resend config in production", () => {
    expect(() => assertEmailEnv(resend)).not.toThrow();
  });

  it("keeps local SMTP as the default outside production", () => {
    expect(() => assertEmailEnv({ NODE_ENV: "development" })).not.toThrow();
    expect(() => assertEmailEnv({})).not.toThrow();
  });

  it("guards the per-call provider too", () => {
    expect(() => emailProviderFromEnv({ NODE_ENV: "production" })).toThrow(
      /EMAIL_PROVIDER must be resend in production/,
    );
  });
});
