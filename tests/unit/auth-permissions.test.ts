import { describe, expect, test } from "bun:test";
import { can, canManageUser, type Permission, ROLES, type Role } from "../../src/auth/permissions";

describe("can", () => {
    // Expected permissions per role, lowest role first.
    const matrix: Record<Role, Permission[]> = {
        contributor: ["changes.suggest"],
        trusted: ["changes.suggest", "changes.publish"],
        maintainer: [
            "changes.suggest",
            "changes.publish",
            "changes.review",
            "admin.portal",
            "text.edit",
            "reports.manage",
        ],
        admin: [
            "changes.suggest",
            "changes.publish",
            "changes.review",
            "admin.portal",
            "text.edit",
            "reports.manage",
            "audit.view",
            "users.manage",
        ],
        superadmin: [
            "changes.suggest",
            "changes.publish",
            "changes.review",
            "admin.portal",
            "text.edit",
            "reports.manage",
            "audit.view",
            "users.manage",
        ],
    };
    const all: Permission[] = [
        "changes.suggest",
        "changes.publish",
        "changes.review",
        "admin.portal",
        "text.edit",
        "reports.manage",
        "audit.view",
        "users.manage",
    ];
    for (const role of ROLES) {
        test(role, () => {
            for (const p of all) expect(can(role, p), p).toBe(matrix[role].includes(p));
        });
    }
});

describe("canManageUser", () => {
    const admin = { id: 1, role: "admin" as const };
    const superadmin = { id: 2, role: "superadmin" as const };
    const maintainer = { id: 3, role: "maintainer" as const };
    const contributor = { id: 4, role: "contributor" as const };
    const otherAdmin = { id: 5, role: "admin" as const };

    test("nobody manages themself", () => {
        expect(canManageUser(admin, admin, "contributor")).toBe("self");
        expect(canManageUser(superadmin, superadmin, "admin")).toBe("self");
    });

    test("below admin, nobody manages anyone", () => {
        expect(canManageUser(maintainer, contributor, "trusted")).toBe("rank");
    });

    test("an admin manages people up to maintainer, granting roles up to maintainer", () => {
        expect(canManageUser(admin, contributor, "maintainer")).toBeNull();
        expect(canManageUser(admin, maintainer, "contributor")).toBeNull();
        expect(canManageUser(admin, contributor)).toBeNull();
    });

    test("an admin cannot raise anyone to admin", () => {
        expect(canManageUser(admin, contributor, "admin")).toBe("role");
        expect(canManageUser(admin, contributor, "superadmin")).toBe("role");
    });

    test("an admin cannot touch another admin or a super admin", () => {
        expect(canManageUser(admin, otherAdmin, "contributor")).toBe("rank");
        expect(canManageUser(admin, superadmin)).toBe("rank");
    });

    test("a super admin manages anyone", () => {
        expect(canManageUser(superadmin, otherAdmin, "contributor")).toBeNull();
        expect(canManageUser(superadmin, contributor, "superadmin")).toBeNull();
    });
});
