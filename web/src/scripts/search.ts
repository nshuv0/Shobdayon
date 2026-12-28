import type { Group, Result } from "../lib/search";

const DELAY_MS = 120;

/** Bind one search box, including when Astro restores a previous page. */
export function initSearch(form: HTMLFormElement): void {
    const input = form.querySelector<HTMLInputElement>("#q");
    const list = form.querySelector<HTMLElement>("#results");
    const status = form.querySelector<HTMLElement>("#search-status");
    const retry = form.querySelector<HTMLButtonElement>("#search-retry");
    if (!input || !list || !status || !retry || form.dataset["bound"]) return;
    form.dataset["bound"] = "true";
    const labels: unknown = JSON.parse(form.dataset["labels"] ?? "{}");
    const label = (key: string) => {
        const value: unknown =
            labels && typeof labels === "object" ? Reflect.get(labels, key) : null;
        return typeof value === "string" ? value : "";
    };
    const number = new Intl.NumberFormat(document.documentElement.lang === "en" ? "en" : "bn-BD");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: AbortController | undefined;
    let composing = false;
    let active = -1;
    let options: HTMLAnchorElement[] = [];
    let exact: HTMLAnchorElement[] = [];
    let rendered = "";

    const clear = () => {
        clearTimeout(timer);
        pending?.abort();
        pending = undefined;
        rendered = "";
        active = -1;
        options = [];
        exact = [];
        input.removeAttribute("aria-activedescendant");
        input.setAttribute("aria-expanded", "false");
        list.replaceChildren();
        status.textContent = "";
        retry.hidden = true;
    };

    const render = (groups: Group[]) => {
        for (const { kind, results } of groups) {
            const group = document.createElement("div");
            group.setAttribute("role", "group");
            group.setAttribute("aria-label", label(kind));
            if (kind !== "bangla") {
                const title = span("result-heading", label(kind));
                title.setAttribute("aria-hidden", "true");
                group.append(title);
            }
            for (const row of results) {
                const link = document.createElement("a");
                link.href = `/word/${row.slug}/`;
                link.setAttribute("role", "option");
                link.setAttribute("aria-selected", "false");
                link.tabIndex = -1;
                link.id = `result-${options.length}`;
                const word = span("lemma", row.lemma);
                word.lang = "bn";
                if (row.homograph) {
                    const sup = document.createElement("sup");
                    sup.className = "homograph";
                    sup.textContent = number.format(row.homograph);
                    word.append(sup);
                }
                const details = span("result-details", "");
                details.append(span("gloss", row.meaning));
                const notes: string[] = [];
                if (row.formType && row.matchedForm)
                    notes.push(`${label(row.formType)} · ${row.matchedForm}`);
                if (row.reasons.length > 1)
                    notes.push(label(kind === "english" ? "banglish" : "english"));
                if (row.draft) notes.push(label("unreviewed"));
                if (notes.length) details.append(span("result-note", notes.join(" · ")));
                link.append(word, details);
                options.push(link);
                if (row.reasons.includes("exact") || row.reasons.includes("form")) exact.push(link);
                group.append(link);
            }
            list.append(group);
        }
        rendered = input.value;
        input.setAttribute("aria-expanded", String(options.length > 0));
        status.textContent = options.length
            ? label("total").replace("{count}", number.format(options.length))
            : label("none");
    };
    const run = async (submit = false) => {
        clear();
        const query = input.value.trim();
        if (!query || composing) return;
        const request = new AbortController();
        pending = request;
        status.textContent = label("loading");
        try {
            const response = await fetch(
                `/api/search.json?${new URLSearchParams({ v: "2", q: query })}`,
                { signal: request.signal },
            );
            if (!response.ok) throw new Error("Search failed");
            const data: unknown = await response.json();
            if (request.signal.aborted || query !== input.value.trim()) return;
            if (!validGroups(data)) throw new Error("Invalid response");
            render(data);
            if (submit && exact.length === 1) exact[0]?.click();
        } catch {
            if (request.signal.aborted) return;
            clear();
            status.textContent = label("failed");
            retry.hidden = false;
        }
    };
    const schedule = () => {
        clear();
        if (!composing && input.value.trim()) timer = setTimeout(() => void run(), DELAY_MS);
    };
    input.addEventListener("compositionstart", () => {
        composing = true;
        clear();
    });
    input.addEventListener("compositionend", () => {
        composing = false;
        schedule();
    });
    input.addEventListener("input", schedule);
    input.addEventListener("keydown", (event) => {
        if (composing || event.isComposing) return;
        if (event.key === "Escape") {
            event.preventDefault();
            clear();
            return;
        }
        if (
            !options.length ||
            rendered !== input.value ||
            !["ArrowDown", "ArrowUp"].includes(event.key)
        )
            return;
        event.preventDefault();
        options[active]?.setAttribute("aria-selected", "false");
        active =
            event.key === "ArrowDown"
                ? (active + 1) % options.length
                : active <= 0
                  ? options.length - 1
                  : active - 1;
        const link = options[active];
        if (link) {
            link.setAttribute("aria-selected", "true");
            input.setAttribute("aria-activedescendant", link.id);
            link.scrollIntoView({ block: "nearest" });
        }
    });
    form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (composing) return;
        if (rendered !== input.value) {
            void run(true);
            return;
        }
        if (active >= 0) options[active]?.click();
        else if (exact.length === 1) exact[0]?.click();
    });
    retry.addEventListener("click", () => {
        input.focus();
        void run();
    });
    document.addEventListener("astro:before-swap", clear, { once: true });
    if (input.value) void run();
}

function span(className: string, text: string): HTMLSpanElement {
    const node = document.createElement("span");
    node.className = className;
    node.textContent = text;
    return node;
}

function validGroups(value: unknown): value is Group[] {
    return (
        Array.isArray(value) &&
        value.every(
            (group: unknown) =>
                typeof group === "object" &&
                group !== null &&
                "kind" in group &&
                typeof group.kind === "string" &&
                ["bangla", "english", "banglish", "spelling", "base"].includes(group.kind) &&
                "results" in group &&
                Array.isArray(group.results) &&
                group.results.every(validResult),
        )
    );
}

function validResult(value: unknown): value is Result {
    if (!value || typeof value !== "object") return false;
    const row = value as Record<string, unknown>;
    return (
        typeof row["lemma"] === "string" &&
        typeof row["slug"] === "string" &&
        /^bn-\d+$/u.test(row["slug"]) &&
        typeof row["meaning"] === "string" &&
        typeof row["draft"] === "boolean" &&
        typeof row["homograph"] === "number" &&
        Array.isArray(row["reasons"]) &&
        row["reasons"].every((r) => typeof r === "string") &&
        [row["formType"], row["matchedForm"]].every((v) => v === undefined || typeof v === "string")
    );
}
