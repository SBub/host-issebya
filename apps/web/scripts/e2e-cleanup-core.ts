import type { SupabaseClient, User } from "@supabase/supabase-js";

// Selects and deletes the data end-to-end runs left behind. Everything they create starts with this
// prefix; a row without it is never matched.
export const E2E_PREFIX = "e2e-";

// Resend's test inbox: it accepts and drops every mail, so none ever bounces, and "+<name>" keeps
// the addresses apart. Hosted Supabase refuses `.test` addresses.
const EMAIL_LOCAL_PART = "delivered+";
const EMAIL_DOMAIN = "@resend.dev";

const TENANT_PAGE = 500;
const USER_PAGE = 1000;

type TenantRow = { id: string; name: string };

export type CleanupResult = {
  tenantsDeleted: number;
  usersDeleted: number;
  // Users who are still a member of a tenant: deleting one could leave it without an owner.
  usersSkipped: number;
  errors: string[];
};

export function e2eEmail(name: string): string {
  return `${EMAIL_LOCAL_PART}${name}${EMAIL_DOMAIN}`;
}

export function isE2eEmail(email: string, prefix: string = E2E_PREFIX): boolean {
  return email.startsWith(`${EMAIL_LOCAL_PART}${prefix}`) && email.endsWith(EMAIL_DOMAIN);
}

function check(error: { message: string } | null, what: string): void {
  if (error) {
    throw new Error(`${what} failed: ${error.message}`);
  }
}

// `%`, `_` and `\` have a meaning in LIKE.
function likePrefix(prefix: string): string {
  return `${prefix.replace(/[\\%_]/g, "\\$&")}%`;
}

// Every match is listed before anything is deleted, so a delete never shifts a page.
async function listTenants(
  service: SupabaseClient,
  prefix: string,
  cutoff: Date,
): Promise<TenantRow[]> {
  const rows: TenantRow[] = [];
  for (let from = 0; ; from += TENANT_PAGE) {
    const { data, error } = await service
      .from("tenant")
      .select("id, name")
      .like("name", likePrefix(prefix))
      .lt("created_at", cutoff.toISOString())
      .order("id")
      .range(from, from + TENANT_PAGE - 1);
    check(error, "listing the tenants");
    const page = (data ?? []) as TenantRow[];
    rows.push(...page.filter((row) => row.name.startsWith(prefix)));
    if (page.length < TENANT_PAGE) {
      return rows;
    }
  }
}

async function listUsers(service: SupabaseClient, prefix: string, cutoff: Date): Promise<User[]> {
  const users: User[] = [];
  for (let page = 1; ; page += 1) {
    const { data, error } = await service.auth.admin.listUsers({ page, perPage: USER_PAGE });
    check(error, "listing the users");
    users.push(
      ...data.users.filter(
        (user) =>
          isE2eEmail(user.email ?? "", prefix) && Date.parse(user.created_at) < cutoff.getTime(),
      ),
    );
    if (data.users.length < USER_PAGE) {
      return users;
    }
  }
}

async function isMember(service: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await service
    .from("tenant_member")
    .select("tenant_id")
    .eq("user_id", userId)
    .limit(1);
  check(error, "reading the memberships");
  return (data ?? []).length > 0;
}

// Deletes the tenants (their data cascades), then the users, that match the prefix and were created
// before the cutoff. One failing row does not stop the others.
export async function cleanupE2e(
  service: SupabaseClient,
  { cutoff, prefix = E2E_PREFIX }: { cutoff: Date; prefix?: string },
): Promise<CleanupResult> {
  if (!prefix.startsWith(E2E_PREFIX)) {
    throw new Error(`refusing a prefix that does not start with ${E2E_PREFIX}`);
  }
  const result: CleanupResult = { tenantsDeleted: 0, usersDeleted: 0, usersSkipped: 0, errors: [] };

  for (const tenant of await listTenants(service, prefix, cutoff)) {
    const { error } = await service.from("tenant").delete().eq("id", tenant.id);
    if (error) {
      result.errors.push(`tenant ${tenant.id}: ${error.message}`);
    } else {
      result.tenantsDeleted += 1;
    }
  }

  for (const user of await listUsers(service, prefix, cutoff)) {
    try {
      if (await isMember(service, user.id)) {
        result.usersSkipped += 1;
        continue;
      }
      check((await service.auth.admin.deleteUser(user.id)).error, "deleting");
      result.usersDeleted += 1;
    } catch (error) {
      result.errors.push(`user ${user.id}: ${(error as Error).message}`);
    }
  }
  return result;
}
