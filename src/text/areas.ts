/**
 * The interface text's sections (the first part of a key), grouped as the admin portal lists
 * them. Each has a readable name, `admin.text.areas.<area>`.
 */
export const TEXT_GROUPS = [
    {
        id: "pages",
        areas: [
            ...["home", "search", "word", "browse", "about", "download", "language"],
            ...["privacy", "terms"],
            ...["nav", "footer", "site", "pager", "notFound", "limit", "reports"],
        ],
    },
    {
        id: "accounts",
        areas: [
            ...["login", "register", "verify", "forgot", "reset", "account", "profile"],
            ...["contributions", "form", "errors", "mail"],
        ],
    },
    {
        id: "editing",
        areas: [
            ...["editor", "fields", "findings", "media", "proposal", "review", "history"],
            ...["compare", "rich"],
        ],
    },
    { id: "admin", areas: ["admin", "audit", "roles", "statuses"] },
    {
        id: "terms",
        areas: [
            ...["pos", "labels", "features", "formTypes", "relationTypes", "exampleOrigins"],
            ...["sources", "regions"],
        ],
    },
] as const;
