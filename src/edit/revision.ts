import type { PageProposal } from "../content/pages";
import type { Proposal } from "./types";

/** Identifies the proposal and live version displayed together, even after same-millisecond edits. */
export function reviewRevision(p: Proposal | PageProposal, liveN: number): string {
    return new Bun.CryptoHasher("sha256")
        .update(
            JSON.stringify([
                p.id,
                p.authorId,
                p.baseN,
                p.updatedAt,
                p.summary,
                "doc" in p ? [p.page, p.doc] : [p.entryId, p.entry],
                liveN,
            ]),
        )
        .digest("hex");
}
