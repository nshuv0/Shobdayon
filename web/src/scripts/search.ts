const DELAY_MS = 80;

/**
 * Shows matches in a dropdown under the search box while someone types. The server renders the list
 * (components/SearchResults.astro). On the home page the address follows, as `/?q=` is a link to a
 * search; the box in the top bar leaves the address of its page alone.
 */
export function initSearch(): void {
    const input = document.querySelector<HTMLInputElement>("#word-search");
    const list = document.querySelector<HTMLElement>("#results");
    const status = document.querySelector<HTMLElement>("#search-status");
    const form = input?.form;
    if (!input || !form || !list || !status || form.dataset["bound"]) return;
    form.dataset["bound"] = "true";
    const leaving = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: AbortController | undefined;
    let shown = input.value.trim();
    let active = -1;

    const options = () => [...list.querySelectorAll<HTMLAnchorElement>("[role=option]")];
    const select = (index: number, scroll = true) => {
        const all = options();
        all[active]?.setAttribute("aria-selected", "false");
        active = index;
        const link = all[active];
        if (link === undefined) {
            input.removeAttribute("aria-activedescendant");
            return;
        }
        link.setAttribute("aria-selected", "true");
        input.setAttribute("aria-activedescendant", link.id);
        if (scroll) link.scrollIntoView({ block: "nearest" });
    };
    const setAddress = (query: string) => {
        if (location.pathname !== "/") return;
        const url = query === "" ? "/" : `/?${new URLSearchParams({ q: query })}`;
        history.replaceState(history.state, "", url);
    };
    /** Opens the dropdown with the best match chosen, so Enter opens that word. */
    const open = () => {
        const count = options().length;
        list.hidden = shown === "";
        select(count > 0 ? 0 : -1, false);
        input.setAttribute("aria-expanded", String(count > 0));
        status.textContent = count > 0 ? "" : (list.textContent?.trim() ?? "");
        setAddress(shown);
    };
    /** What was typed stays in the box; a click there opens the list again. */
    const close = () => {
        clearTimeout(timer);
        pending?.abort();
        if (list.hidden) return;
        list.hidden = true;
        select(-1);
        input.setAttribute("aria-expanded", "false");
        setAddress("");
    };
    const show = (query: string, html: string) => {
        shown = query;
        list.innerHTML = html;
        open();
    };
    /** The last list stays until the next one is ready, so nothing blinks between letters. */
    const run = async () => {
        clearTimeout(timer);
        pending?.abort();
        const query = input.value.trim();
        if (query === shown) {
            if (list.hidden) open();
            return;
        }
        if (query === "") {
            show("", "");
            return;
        }
        const request = new AbortController();
        pending = request;
        let failure = form.dataset["failed"];
        try {
            const response = await fetch(`/search/?${new URLSearchParams({ q: query })}`, {
                signal: request.signal,
            });
            if (response.status === 429) failure = form.dataset["busy"];
            if (!response.ok) throw new Error("Search failed");
            const html = await response.text();
            if (!request.signal.aborted) show(query, html);
        } catch {
            if (request.signal.aborted) return;
            const message = document.createElement("p");
            message.className = "search-note";
            message.textContent = failure ?? "";
            show(query, message.outerHTML);
            shown = ""; // Enter tries again
        }
    };

    input.addEventListener("input", () => {
        clearTimeout(timer);
        timer = setTimeout(() => void run(), input.value.trim() === "" ? 0 : DELAY_MS);
    });
    input.addEventListener("click", () => {
        if (list.hidden) void run();
    });
    input.addEventListener("keydown", (event) => {
        if (event.isComposing) return;
        const count = options().length;
        if (event.key === "Escape" && !list.hidden) {
            event.preventDefault(); // the browser would also empty the box
            close();
        } else if (event.key === "ArrowDown" && list.hidden) {
            event.preventDefault();
            void run();
        } else if (event.key === "ArrowDown" && count > 0) {
            event.preventDefault();
            select((active + 1) % count);
        } else if (event.key === "ArrowUp" && !list.hidden && count > 0) {
            event.preventDefault();
            select(active <= 0 ? count - 1 : active - 1);
        }
    });
    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        await run();
        if (input.value.trim() === shown) options()[active]?.click();
    });
    form.querySelector(".search-clear")?.addEventListener("click", () => {
        input.value = "";
        input.focus();
        void run();
    });
    // The mouse moves the same highlight as the arrow keys, so there is only ever one.
    list.addEventListener("pointermove", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const row = target?.closest<HTMLAnchorElement>("[role=option]");
        const index = row ? options().indexOf(row) : -1;
        if (index >= 0 && index !== active) select(index, false);
    });
    const closeOutside = (event: Event) => {
        if (event.target instanceof Node && !form.contains(event.target)) close();
    };
    document.addEventListener("click", closeOutside, { capture: true, signal: leaving.signal });
    document.addEventListener("focusin", closeOutside, { signal: leaving.signal });
    document.addEventListener(
        "astro:before-swap",
        () => {
            clearTimeout(timer);
            pending?.abort();
            leaving.abort();
        },
        { once: true },
    );

    if (!list.hidden) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(input.value.length, input.value.length);
        open();
    }
}
