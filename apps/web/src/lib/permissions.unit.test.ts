import { describe, expect, it } from "vitest";
import {
  canCreateKb,
  canCreateProperty,
  canCreateUnit,
  canDelete,
  canEdit,
  canManageBilling,
  canManagePayouts,
  roleFor,
} from "@/lib/permissions";

describe("permissions", () => {
  it("lets owners do everything", () => {
    expect(canEdit("owner")).toBe(true);
    expect(canDelete("owner")).toBe(true);
    expect(canCreateProperty("owner")).toBe(true);
    expect(canCreateUnit("owner")).toBe(true);
    expect(canCreateKb("owner")).toBe(true);
    expect(canManageBilling("owner")).toBe(true);
    expect(canManagePayouts("owner")).toBe(true);
  });

  it("lets staff edit and add kb entries, but not delete or create properties and units", () => {
    expect(canEdit("staff")).toBe(true);
    expect(canCreateKb("staff")).toBe(true);
    expect(canDelete("staff")).toBe(false);
    expect(canCreateProperty("staff")).toBe(false);
    expect(canCreateUnit("staff")).toBe(false);
    expect(canManageBilling("staff")).toBe(false);
    expect(canManagePayouts("staff")).toBe(false);
  });

  it("resolves the role per tenant", () => {
    const memberships = [
      { tenant_id: "x", role: "staff" as const },
      { tenant_id: "y", role: "owner" as const },
    ];
    expect(roleFor(memberships, "x")).toBe("staff");
    expect(roleFor(memberships, "y")).toBe("owner");
    expect(roleFor(memberships, "z")).toBeNull();
  });
});
