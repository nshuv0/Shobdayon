/** Who may do what. The one place role rules live; the website and the CLI both ask here. */

export type Role = (typeof ROLES)[number];
export type Status = (typeof STATUSES)[number];
export type Permission =
    | "changes.suggest"
    | "changes.publish"
    | "changes.review"
    | "admin.portal"
    | "text.edit"
    | "sources.manage"
    | "lists.manage"
    | "reports.manage"
    | "audit.view"
    | "users.manage";

/** Why an account change is refused. */
export type Refusal = "self" | "rank" | "role" | "last-superadmin";

/** Lowest to highest. */
export const ROLES = ["contributor", "trusted", "maintainer", "admin", "superadmin"] as const;
export const STATUSES = ["active", "suspended", "blocked"] as const;

/** The lowest role that has each permission. */
const MIN_ROLE: Readonly<Record<Permission, Role>> = {
    "changes.suggest": "contributor",
    "changes.publish": "trusted",
    "changes.review": "maintainer",
    "admin.portal": "maintainer",
    "text.edit": "maintainer",
    "sources.manage": "maintainer",
    "lists.manage": "maintainer",
    "reports.manage": "maintainer",
    "audit.view": "admin",
    "users.manage": "admin",
};
/** Admins manage people up to maintainer and grant roles up to maintainer. */
const ADMIN_LIMIT: Role = "maintainer";

export function isRole(value: string): value is Role {
    return (ROLES as readonly string[]).includes(value);
}

export function roleRank(role: Role): number {
    return ROLES.indexOf(role);
}

export function can(role: Role, permission: Permission): boolean {
    return roleRank(role) >= roleRank(MIN_ROLE[permission]);
}

/**
 * Whether `actor` may change `target` (and, if given, give them `newRole`). Null when allowed.
 * The last-super-admin guard needs the database, so `users.ts` applies it.
 */
export function canManageUser(
    actor: { id: number; role: Role },
    target: { id: number; role: Role },
    newRole?: Role,
): Refusal | null {
    if (actor.id === target.id) return "self";
    if (!can(actor.role, "users.manage")) return "rank";
    if (actor.role === "superadmin") return null;
    if (roleRank(target.role) > roleRank(ADMIN_LIMIT)) return "rank";
    if (newRole !== undefined && roleRank(newRole) > roleRank(ADMIN_LIMIT)) return "role";
    return null;
}
