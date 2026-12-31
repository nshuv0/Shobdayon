import type { LexicalEntry } from "../schema/entry";

export type VersionKind = (typeof VERSION_KINDS)[number];
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/**
 * One saved state of a word. Names are null when the account is absent or deleted; pages show
 * "deleted user" when the ID is set but the name is null.
 */
export type Version = {
    entryId: string;
    n: number;
    entry: LexicalEntry;
    at: string;
    authorId: number | null;
    authorName: string | null;
    reviewerId: number | null;
    reviewerName: string | null;
    kind: VersionKind;
    reason: string | null;
    proposalId: number | null;
};

/** A change waiting for (or decided by) a maintainer. `entryId` is null for a new word. */
export type Proposal = {
    id: number;
    entryId: string | null;
    baseN: number | null;
    entry: LexicalEntry;
    summary: string;
    authorId: number;
    authorName: string | null;
    status: ProposalStatus;
    warnings: number;
    createdAt: string;
    updatedAt: string;
    reviewerId: number | null;
    reviewerName: string | null;
    reviewedAt: string | null;
    reviewNote: string | null;
};

export type Comment = {
    id: number;
    authorId: number;
    authorName: string | null;
    at: string;
    body: string;
};

/** Closed lists, mirrored by the CHECK constraints in `src/db/schema.ts`. */
export const VERSION_KINDS = [
    "baseline",
    "edit",
    "proposal",
    "check",
    "revert",
    "import",
    "remove",
    "restore",
] as const;
export const PROPOSAL_STATUSES = ["pending", "approved", "rejected", "withdrawn"] as const;
