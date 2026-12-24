// What the dashboard offers to each role. Mirrors RLS, which stays the real guard: members
// (owners and staff) read and update property, unit and knowledge base rows and insert knowledge
// base entries; only owners insert properties and units and delete anything.

export type MemberRole = "owner" | "staff";

export type Membership = { tenant_id: string; role: MemberRole };

export function canEdit(role: MemberRole): boolean {
  return role === "owner" || role === "staff";
}

export function canDelete(role: MemberRole): boolean {
  return role === "owner";
}

export function canCreateProperty(role: MemberRole): boolean {
  return role === "owner";
}

export function canCreateUnit(role: MemberRole): boolean {
  return role === "owner";
}

export function canCreateKb(role: MemberRole): boolean {
  return canEdit(role);
}

// Plan, Checkout and the Customer Portal (issue #60).
export function canManageBilling(role: MemberRole): boolean {
  return role === "owner";
}

// Stripe Connect onboarding and the Payouts page (issue #161).
export function canManagePayouts(role: MemberRole): boolean {
  return role === "owner";
}

// The caller's role in one tenant, or null when they are not a member of it.
export function roleFor(memberships: readonly Membership[], tenantId: string): MemberRole | null {
  return memberships.find((membership) => membership.tenant_id === tenantId)?.role ?? null;
}
