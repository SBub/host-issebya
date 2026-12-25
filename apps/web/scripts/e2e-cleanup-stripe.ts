import { E2E_PREFIX, isE2eEmail } from "./e2e-cleanup-core";

// Selects and deletes the connected accounts end-to-end runs left in Stripe's test mode. The caller
// makes the client, only with a test key (e2e-stripe-key.ts).

// The payouts flow writes its tenant name under this metadata key (e2e/support/stripe.ts).
export const E2E_ACCOUNT_METADATA_KEY = "e2e";

const ACCOUNT_PAGE = 100;

type Account = { id: string; email?: string | null; metadata?: Record<string, string> | null };

// The part of the Stripe client the cleanup uses, so tests inject a fake.
export type CleanupStripe = {
  accounts: {
    list(params: {
      created: { lt: number };
      limit: number;
      starting_after?: string;
    }): Promise<{ data: Account[]; has_more: boolean }>;
    del(id: string): Promise<unknown>;
  };
};

// Stripe's messages can quote account data, so only the code is shown.
export function stripeErrorCode(error: unknown): string {
  const { code, type, name } = error as { code?: string; type?: string; name?: string };
  return code ?? type ?? name ?? "unknown";
}

// The email finds an account whose test died before it was marked.
function isE2eAccount(account: Account, prefix: string): boolean {
  const mark = account.metadata?.[E2E_ACCOUNT_METADATA_KEY] ?? "";
  return mark.startsWith(prefix) || isE2eEmail(account.email ?? "", prefix);
}

// Every match is listed before anything is deleted, so a delete never shifts a page.
async function listAccounts(
  stripe: CleanupStripe,
  prefix: string,
  cutoff: Date,
): Promise<Account[]> {
  const accounts: Account[] = [];
  const created = { lt: Math.floor(cutoff.getTime() / 1000) };
  let last: string | undefined;
  for (;;) {
    const page = await stripe.accounts.list({
      created,
      limit: ACCOUNT_PAGE,
      ...(last ? { starting_after: last } : {}),
    });
    accounts.push(...page.data.filter((account) => isE2eAccount(account, prefix)));
    last = page.data.at(-1)?.id;
    if (!page.has_more || !last) {
      return accounts;
    }
  }
}

// Deletes the e2e accounts created before the cutoff. One failing account does not stop the others.
export async function cleanupE2eAccounts(
  stripe: CleanupStripe,
  { cutoff, prefix = E2E_PREFIX }: { cutoff: Date; prefix?: string },
): Promise<{ accountsDeleted: number; errors: string[] }> {
  if (!prefix.startsWith(E2E_PREFIX)) {
    throw new Error(`refusing a prefix that does not start with ${E2E_PREFIX}`);
  }
  const result = { accountsDeleted: 0, errors: [] as string[] };
  for (const { id } of await listAccounts(stripe, prefix, cutoff)) {
    try {
      await stripe.accounts.del(id);
      result.accountsDeleted += 1;
    } catch (error) {
      result.errors.push(`connected account ${id}: ${stripeErrorCode(error)}`);
    }
  }
  return result;
}
