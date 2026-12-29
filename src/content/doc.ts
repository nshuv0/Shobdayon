/**
 * Rich text for editable pages. A document is ProseMirror-style JSON (what the Tiptap editor
 * produces), never HTML: `parseDoc` accepts only a fixed set of blocks, marks and attributes and
 * rebuilds the document from them, and `renderDoc` writes HTML from that safe shape, so nothing
 * a browser could run can be stored or shown.
 */

export type Mark =
    | { type: "bold" }
    | { type: "italic" }
    | { type: "underline" }
    | { type: "link"; attrs: { href: string } };

export type Inline = { type: "text"; text: string; marks?: Mark[] } | { type: "hardBreak" };

export type Block =
    | { type: "paragraph"; content: Inline[] }
    | { type: "heading"; attrs: { level: 2 | 3 | 4 }; content: Inline[] }
    | { type: "bulletList"; content: ListItem[] }
    | { type: "orderedList"; attrs: { start: number }; content: ListItem[] }
    | { type: "blockquote"; content: Block[] }
    | { type: "horizontalRule" };

export type ListItem = { type: "listItem"; content: Block[] };

export type Doc = { type: "doc"; content: Block[] };

/** Limits that keep a page readable and a request small. */
export const DOC_LIMITS = { chars: 400_000, nodes: 20_000, depth: 6, href: 2000 } as const;

const MARKS = ["bold", "italic", "underline", "link"] as const;
// Web addresses, mail links and links inside the site; anything else (javascript:, data:…) is dropped.
const SAFE_HREF = /^(?:https?:\/\/[^\s]+|mailto:[^\s]+|\/(?!\/)[^\s]*)$/u;

export function emptyDoc(): Doc {
    return { type: "doc", content: [] };
}

/** Whether the document has no text at all (an empty paragraph counts as none). */
export function isBlank(doc: Doc): boolean {
    return !hasText(doc.content);
}

/** Reads a stored or submitted document; null when it is not valid JSON or not a valid document. */
export function parseDocJson(raw: string): Doc | null {
    if (raw.length > DOC_LIMITS.chars) return null;
    try {
        return parseDoc(JSON.parse(raw) as unknown);
    } catch {
        return null;
    }
}

/**
 * Checks an untrusted value and returns a clean copy of it: only known nodes, marks and attributes,
 * text in Unicode NFC (joiners kept), unsafe links dropped. Null if the structure is not allowed.
 */
export function parseDoc(value: unknown): Doc | null {
    const budget = { nodes: 0 };
    if (!isRecord(value) || value["type"] !== "doc") return null;
    const content = blocks(value["content"], 1, budget);
    return content === null ? null : { type: "doc", content };
}

/** The document as HTML, for `set:html`. */
export function renderDoc(doc: Doc): string {
    return doc.content.map(renderBlock).join("");
}

// #region Parsing
function blocks(value: unknown, depth: number, budget: { nodes: number }): Block[] | null {
    if (value === undefined) return [];
    if (!Array.isArray(value) || depth > DOC_LIMITS.depth) return null;
    const out: Block[] = [];
    for (const raw of value) {
        const block = parseBlock(raw, depth, budget);
        if (block === null) return null;
        out.push(block);
    }
    return out;
}

function parseBlock(raw: unknown, depth: number, budget: { nodes: number }): Block | null {
    if (!isRecord(raw) || ++budget.nodes > DOC_LIMITS.nodes) return null;
    const attrs = isRecord(raw["attrs"]) ? raw["attrs"] : {};
    switch (raw["type"]) {
        case "paragraph": {
            const content = inlines(raw["content"], budget);
            return content === null ? null : { type: "paragraph", content };
        }
        case "heading": {
            const level = attrs["level"];
            const content = inlines(raw["content"], budget);
            if (content === null || (level !== 2 && level !== 3 && level !== 4)) return null;
            return { type: "heading", attrs: { level }, content };
        }
        case "bulletList":
        case "orderedList": {
            const items = listItems(raw["content"], depth, budget);
            if (items === null) return null;
            if (raw["type"] === "bulletList") return { type: "bulletList", content: items };
            const start = attrs["start"];
            const ok = typeof start === "number" && Number.isInteger(start) && start >= 1;
            return { type: "orderedList", attrs: { start: ok ? start : 1 }, content: items };
        }
        case "blockquote": {
            const content = blocks(raw["content"], depth + 1, budget);
            return content === null ? null : { type: "blockquote", content };
        }
        case "horizontalRule":
            return { type: "horizontalRule" };
        default:
            return null;
    }
}

function listItems(value: unknown, depth: number, budget: { nodes: number }): ListItem[] | null {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return null;
    const out: ListItem[] = [];
    for (const raw of value) {
        if (!isRecord(raw) || raw["type"] !== "listItem" || ++budget.nodes > DOC_LIMITS.nodes) {
            return null;
        }
        const content = blocks(raw["content"], depth + 1, budget);
        if (content === null) return null;
        out.push({ type: "listItem", content });
    }
    return out;
}

function inlines(value: unknown, budget: { nodes: number }): Inline[] | null {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return null;
    const out: Inline[] = [];
    for (const raw of value) {
        if (!isRecord(raw) || ++budget.nodes > DOC_LIMITS.nodes) return null;
        if (raw["type"] === "hardBreak") {
            out.push({ type: "hardBreak" });
        } else if (raw["type"] === "text" && typeof raw["text"] === "string") {
            const text = raw["text"].normalize("NFC");
            if (text === "") continue;
            const marks = parseMarks(raw["marks"]);
            if (marks === null) return null;
            out.push(marks.length === 0 ? { type: "text", text } : { type: "text", text, marks });
        } else {
            return null;
        }
    }
    return out;
}

function parseMarks(value: unknown): Mark[] | null {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return null;
    const found = new Map<string, Mark>();
    for (const raw of value) {
        if (!isRecord(raw) || typeof raw["type"] !== "string") return null;
        const type = raw["type"];
        if (!(MARKS as readonly string[]).includes(type)) return null;
        if (type === "link") {
            const attrs = isRecord(raw["attrs"]) ? raw["attrs"] : {};
            const href = typeof attrs["href"] === "string" ? attrs["href"].trim() : "";
            // An unsafe link keeps its text but is no link.
            if (href.length <= DOC_LIMITS.href && SAFE_HREF.test(href)) {
                found.set("link", { type: "link", attrs: { href } });
            }
        } else if (type === "bold" || type === "italic" || type === "underline") {
            found.set(type, { type });
        }
    }
    // A fixed order, so the same text always gives the same JSON.
    return MARKS.flatMap((m) => {
        const mark = found.get(m);
        return mark === undefined ? [] : [mark];
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasText(nodes: readonly (Block | ListItem | Inline)[]): boolean {
    return nodes.some((n) => {
        if (n.type === "text") return n.text.trim() !== "";
        if (n.type === "horizontalRule" || n.type === "hardBreak") return false;
        return hasText(n.content);
    });
}
// #endregion

// #region Rendering
function renderBlock(block: Block): string {
    switch (block.type) {
        case "paragraph":
            return `<p>${block.content.map(renderInline).join("")}</p>`;
        case "heading":
            return `<h${block.attrs.level}>${block.content.map(renderInline).join("")}</h${block.attrs.level}>`;
        case "bulletList":
            return `<ul>${block.content.map(renderItem).join("")}</ul>`;
        case "orderedList":
            return `<ol${block.attrs.start === 1 ? "" : ` start="${block.attrs.start}"`}>${block.content.map(renderItem).join("")}</ol>`;
        case "blockquote":
            return `<blockquote>${block.content.map(renderBlock).join("")}</blockquote>`;
        case "horizontalRule":
            return "<hr>";
    }
}

function renderItem(item: ListItem): string {
    return `<li>${item.content.map(renderBlock).join("")}</li>`;
}

function renderInline(node: Inline): string {
    if (node.type === "hardBreak") return "<br>";
    let html = escapeHtml(node.text);
    for (const mark of [...(node.marks ?? [])].reverse()) {
        if (mark.type === "bold") html = `<strong>${html}</strong>`;
        else if (mark.type === "italic") html = `<em>${html}</em>`;
        else if (mark.type === "underline") html = `<u>${html}</u>`;
        else {
            const href = mark.attrs.href;
            const external = !href.startsWith("/");
            const rel = external ? ' rel="noopener nofollow"' : "";
            html = `<a href="${escapeHtml(href)}"${rel}>${html}</a>`;
        }
    }
    return html;
}

export function escapeHtml(text: string): string {
    return text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}
// #endregion
