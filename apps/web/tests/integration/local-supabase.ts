import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type LocalSupabase = { url: string; anonKey: string; mailpitUrl: string };

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
const DEFAULT_MAILPIT_URL = "http://127.0.0.1:54534";
const MAIL_WAIT_MS = 10_000;

function isLocal(raw: string): boolean {
  try {
    return LOCAL_HOSTS.has(new URL(raw).hostname);
  } catch {
    return false;
  }
}

// The local stack when it is configured and answering, else null. Never a hosted project.
export async function localSupabase(): Promise<LocalSupabase | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const mailpitUrl = process.env.SUPABASE_MAILPIT_URL || DEFAULT_MAILPIT_URL;
  if (!url || !anonKey || !isLocal(url) || !isLocal(mailpitUrl)) {
    return null;
  }
  try {
    const health = await fetch(`${url}/auth/v1/health`, {
      headers: { apikey: anonKey },
      signal: AbortSignal.timeout(2000),
    });
    return health.ok ? { url, anonKey, mailpitUrl } : null;
  } catch {
    return null;
  }
}

export function anonClient(env: LocalSupabase): SupabaseClient {
  return createClient(env.url, env.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

type MailpitSearch = { messages: { ID: string }[] };
type MailpitMessage = { Text: string; HTML: string };

async function readLatestMail(env: LocalSupabase, email: string): Promise<MailpitMessage> {
  const query = encodeURIComponent(`to:"${email}"`);
  const deadline = Date.now() + MAIL_WAIT_MS;
  while (Date.now() < deadline) {
    const search = await fetch(`${env.mailpitUrl}/api/v1/search?query=${query}`);
    if (search.ok) {
      const { messages } = (await search.json()) as MailpitSearch;
      const latest = messages[0];
      if (latest) {
        const message = await fetch(`${env.mailpitUrl}/api/v1/message/${latest.ID}`);
        if (message.ok) {
          return (await message.json()) as MailpitMessage;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No email for ${email} in Mailpit after ${MAIL_WAIT_MS} ms`);
}

const CODE_PATTERN = /\b(\d{6})\b/;
const TOKEN_HASH_PATTERN = /token=([0-9a-f]+)/i;

// Logs a fresh client in through email OTP, reading the email from the local mail catcher.
export async function loginWithOtp(env: LocalSupabase, email: string): Promise<SupabaseClient> {
  const client = anonClient(env);
  const sent = await client.auth.signInWithOtp({ email });
  if (sent.error) {
    throw sent.error;
  }

  const mail = await readLatestMail(env, email);
  const code = CODE_PATTERN.exec(mail.Text)?.[1];
  if (code) {
    const verified = await client.auth.verifyOtp({ email, token: code, type: "email" });
    if (verified.error) {
      throw verified.error;
    }
    return client;
  }

  const tokenHash = TOKEN_HASH_PATTERN.exec(`${mail.Text} ${mail.HTML}`)?.[1];
  if (!tokenHash) {
    throw new Error(`The email to ${email} carries neither a code nor a token`);
  }
  console.warn(
    "The 6-digit email template is not loaded; restart the local stack to pick up supabase/templates. Logging in through the token hash instead.",
  );
  const verified = await client.auth.verifyOtp({ token_hash: tokenHash, type: "email" });
  if (verified.error) {
    throw verified.error;
  }
  return client;
}
