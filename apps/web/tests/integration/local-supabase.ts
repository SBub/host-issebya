import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { isLocalUrl, readSupabaseStatusEnv } from "../../scripts/local-supabase-env";

export type LocalSupabase = { url: string; anonKey: string; mailpitUrl: string };

const DEFAULT_MAILPIT_URL = "http://127.0.0.1:54534";
const MAIL_WAIT_MS = 10_000;
const PROBE_ATTEMPTS = 3;
const PROBE_TIMEOUT_MS = 5_000;
const PROBE_RETRY_DELAY_MS = 1_000;

// The anon URL and key from the environment when both are set, else from
// `yarn supabase status -o env`. Never the service role key.
async function configuredStack(): Promise<LocalSupabase | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (url && anonKey) {
    return { url, anonKey, mailpitUrl: process.env.SUPABASE_MAILPIT_URL || DEFAULT_MAILPIT_URL };
  }
  const status = await readSupabaseStatusEnv();
  if (!status?.API_URL || !status.ANON_KEY) {
    return null;
  }
  return {
    url: status.API_URL,
    anonKey: status.ANON_KEY,
    mailpitUrl: status.MAILPIT_URL || status.INBUCKET_URL || DEFAULT_MAILPIT_URL,
  };
}

// The stack probe runs while other suites load the same local Supabase, so one short timeout
// skips (or, under REQUIRE_LOCAL_STACK=1, fails) on a stack that is up. Retry first.
export async function probeFetch(
  url: string,
  init: RequestInit = {},
  options: {
    attempts?: number;
    timeoutMs?: number;
    delayMs?: number;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<Response> {
  const {
    attempts = PROBE_ATTEMPTS,
    timeoutMs = PROBE_TIMEOUT_MS,
    delayMs = PROBE_RETRY_DELAY_MS,
    fetchImpl = fetch,
  } = options;
  let failure: Error = new Error("the probe made no attempt");
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (response.ok) {
        return response;
      }
      failure = new Error(`HTTP ${response.status}`);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw failure;
}

// The local stack when it is answering, else null. Never a hosted project.
export async function localSupabase(): Promise<LocalSupabase | null> {
  const stack = await configuredStack();
  if (!stack || !isLocalUrl(stack.url) || !isLocalUrl(stack.mailpitUrl)) {
    return null;
  }
  try {
    await probeFetch(`${stack.url}/auth/v1/health`, { headers: { apikey: stack.anonKey } });
    return stack;
  } catch {
    return null;
  }
}

// Reports why an integration test skips. CI sets REQUIRE_LOCAL_STACK=1: there a skip is a failure.
export function skipOrFail(
  message: string,
  env: Record<string, string | undefined> = process.env,
): void {
  if (env.REQUIRE_LOCAL_STACK === "1") {
    throw new Error(`REQUIRE_LOCAL_STACK=1: ${message}`);
  }
  console.warn(message);
}

export function anonClient(env: LocalSupabase): SupabaseClient {
  return createClient(env.url, env.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

type MailpitSearch = { messages: { ID: string }[] };
type MailpitMessage = { Text: string; HTML: string };

async function mailIds(env: LocalSupabase, email: string): Promise<string[]> {
  const query = encodeURIComponent(`to:"${email}"`);
  const search = await fetch(`${env.mailpitUrl}/api/v1/search?query=${query}`);
  if (!search.ok) {
    return [];
  }
  const { messages } = (await search.json()) as MailpitSearch;
  return messages.map((message) => message.ID);
}

// The newest email to the address that is not in `seen` (a reused address, like the demo host,
// already has older codes in Mailpit).
async function readNewMail(
  env: LocalSupabase,
  email: string,
  seen: ReadonlySet<string>,
): Promise<MailpitMessage> {
  const deadline = Date.now() + MAIL_WAIT_MS;
  while (Date.now() < deadline) {
    const latest = (await mailIds(env, email)).find((id) => !seen.has(id));
    if (latest) {
      const message = await fetch(`${env.mailpitUrl}/api/v1/message/${latest}`);
      if (message.ok) {
        return (await message.json()) as MailpitMessage;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No email for ${email} in Mailpit after ${MAIL_WAIT_MS} ms`);
}

const CODE_PATTERN = /\b(\d{6})\b/;
const TOKEN_HASH_PATTERN = /token=([0-9a-f]+)/i;

// The 6-digit code of an OTP email, else its token hash. CI sets REQUIRE_OTP_CODE=1: there a
// missing code means the stack did not load the 6-digit template, and that fails instead.
export function readOtp(
  mail: { Text: string; HTML: string },
  email: string,
  env: Record<string, string | undefined> = process.env,
): { code: string } | { tokenHash: string } {
  const code = CODE_PATTERN.exec(mail.Text)?.[1];
  if (code) {
    return { code };
  }
  if (env.REQUIRE_OTP_CODE === "1") {
    throw new Error(
      `REQUIRE_OTP_CODE=1: the email to ${email} has no 6-digit code; the 6-digit template is not loaded (restart the local stack to pick up supabase/templates)`,
    );
  }
  const tokenHash = TOKEN_HASH_PATTERN.exec(`${mail.Text} ${mail.HTML}`)?.[1];
  if (!tokenHash) {
    throw new Error(`The email to ${email} carries neither a code nor a token`);
  }
  return { tokenHash };
}

// Logs a new client in through email OTP, reading the email from the local mail catcher.
export async function loginWithOtp(env: LocalSupabase, email: string): Promise<SupabaseClient> {
  const client = anonClient(env);
  const seen = new Set(await mailIds(env, email));
  const sent = await client.auth.signInWithOtp({ email });
  if (sent.error) {
    throw sent.error;
  }

  const otp = readOtp(await readNewMail(env, email, seen), email);
  if ("code" in otp) {
    const verified = await client.auth.verifyOtp({ email, token: otp.code, type: "email" });
    if (verified.error) {
      throw verified.error;
    }
    return client;
  }

  console.warn(
    "The 6-digit email template is not loaded; restart the local stack to pick up supabase/templates. Logging in through the token hash instead.",
  );
  const verified = await client.auth.verifyOtp({ token_hash: otp.tokenHash, type: "email" });
  if (verified.error) {
    throw verified.error;
  }
  return client;
}
