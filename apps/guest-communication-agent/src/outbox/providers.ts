import nodemailer from "nodemailer";
import type { Email } from "@/outbox/emails";

interface SendInput extends Email {
  // The outbox row id: the provider drops a second send with the same key.
  idempotencyKey: string;
}

export interface EmailProvider {
  send(input: SendInput): Promise<{ providerMessageId: string }>;
}

type Env = Record<string, string | undefined>;

const RESEND_URL = "https://api.resend.com/emails";
const ERROR_BODY_MAX = 200;
const LOCAL_SMTP_HOSTS = new Set(["127.0.0.1", "localhost"]);
const DEFAULT_SMTP_HOST = "127.0.0.1";
const DEFAULT_SMTP_PORT = 54535;
const DEFAULT_LOCAL_FROM = "Host Issebya <no-reply@localhost>";
const DEFAULT_LOCAL_WEB_APP_URL = "http://localhost:3011";

export function resendProvider({
  apiKey,
  from,
  fetchImpl = fetch,
}: {
  apiKey: string;
  from: string;
  fetchImpl?: typeof fetch;
}): EmailProvider {
  return {
    async send(input) {
      const response = await fetchImpl(RESEND_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": input.idempotencyKey,
        },
        body: JSON.stringify({
          from,
          to: input.to,
          subject: input.subject,
          text: input.text,
          html: input.html,
        }),
      });
      if (!response.ok) {
        const body = (await response.text().catch(() => "")).slice(0, ERROR_BODY_MAX);
        throw new Error(`resend ${response.status}: ${body}`);
      }
      const json = (await response.json()) as { id?: string };
      if (!json.id) {
        throw new Error("resend: response has no id");
      }
      return { providerMessageId: json.id };
    },
  };
}

interface SmtpTransport {
  sendMail(message: {
    from: string;
    to: string[];
    subject: string;
    text: string;
    html: string;
    messageId: string;
    headers: Record<string, string>;
  }): Promise<{ messageId: string }>;
}

// Local mail catcher only: a non-local host would send real email from a developer machine.
export function smtpProvider({
  host,
  port,
  from,
  transport,
}: {
  host: string;
  port: number;
  from: string;
  transport?: SmtpTransport;
}): EmailProvider {
  if (!LOCAL_SMTP_HOSTS.has(host)) {
    throw new Error(`SMTP_HOST must be 127.0.0.1 or localhost, got ${host}`);
  }
  const smtp: SmtpTransport =
    transport ?? nodemailer.createTransport({ host, port, secure: false });
  return {
    async send(input) {
      const info = await smtp.sendMail({
        from,
        to: input.to,
        subject: input.subject,
        text: input.text,
        html: input.html,
        messageId: `<${input.idempotencyKey}@outbox.local>`,
        headers: { "X-Outbox-Id": input.idempotencyKey },
      });
      return { providerMessageId: info.messageId };
    },
  };
}

function required(env: Env, name: string): string {
  const value = env[name];
  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }
  return value;
}

// Production never falls back to the local SMTP default.
function providerName(env: Env): "resend" | "smtp" {
  if (env.NODE_ENV === "production" && env.EMAIL_PROVIDER !== "resend") {
    throw new Error(
      `EMAIL_PROVIDER must be resend in production (got ${env.EMAIL_PROVIDER || "unset"})`,
    );
  }
  const name = env.EMAIL_PROVIDER || "smtp";
  if (name !== "resend" && name !== "smtp") {
    throw new Error(`Unknown EMAIL_PROVIDER: ${name} (expected resend or smtp)`);
  }
  return name;
}

export function emailProviderFromEnv(env: Env = process.env): EmailProvider {
  if (providerName(env) === "resend") {
    return resendProvider({
      apiKey: required(env, "RESEND_API_KEY"),
      from: required(env, "EMAIL_FROM"),
    });
  }
  const port = Number(env.SMTP_PORT || DEFAULT_SMTP_PORT);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`SMTP_PORT is not a port: ${env.SMTP_PORT}`);
  }
  return smtpProvider({
    host: env.SMTP_HOST || DEFAULT_SMTP_HOST,
    port,
    from: env.EMAIL_FROM || DEFAULT_LOCAL_FROM,
  });
}

export function webAppUrlFromEnv(env: Env = process.env): string {
  if (providerName(env) === "resend") {
    return required(env, "WEB_APP_URL");
  }
  return env.WEB_APP_URL || DEFAULT_LOCAL_WEB_APP_URL;
}

// Startup check (src/instrumentation.ts register()): in production, throws on a missing
// EMAIL_PROVIDER=resend, RESEND_API_KEY, EMAIL_FROM or WEB_APP_URL. Never includes a value.
export function assertEmailEnv(env: Env = process.env): void {
  if (env.NODE_ENV !== "production") {
    return;
  }
  emailProviderFromEnv(env);
  webAppUrlFromEnv(env);
}
