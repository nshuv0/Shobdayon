// The word editor's repeating parts: add from a <template>, move up or down, remove. Field names
// are bracketed paths (`senses[0][examples][1][text_bn]`), rebuilt from the page order on submit,
// so the server reads items in the order shown. Without this script the form still saves (the
// rows open and close by themselves, being <details>); the script adds "open all" and "close all"
// and makes the outline links open a section that is closed.

import { enhanceTags } from "./tags";

/** Wires the add, move and remove buttons and renames the fields on submit. */
export function setUpEditor(form: HTMLFormElement): void {
    enhanceTags(form);
    form.addEventListener("click", (event) => {
        const button = event.target instanceof Element ? event.target.closest("button") : null;
        if (button === null || button.type !== "button") return;
        const add = button.dataset["add"];
        if (add !== undefined) {
            addItem(form, button, add);
            return;
        }
        const item = button.closest(".ed-item");
        if (item === null) return;
        const act = button.dataset["act"];
        if (act === "remove") item.remove();
        else if (act === "up") item.previousElementSibling?.before(item);
        else if (act === "down") item.nextElementSibling?.after(item);
    });
    form.addEventListener("submit", () => renameFields(form));
    setUpOutline(form);
    form.addEventListener("click", (event) => {
        const button = event.target instanceof Element ? event.target.closest("button") : null;
        if (button?.name !== "intent" || button.value !== "preview") return;
        event.preventDefault();
        void showPreview(form);
    });
    // A click on the dark area around the dialog closes it.
    const dialog = document.getElementById("preview-dialog");
    dialog?.addEventListener("click", (event) => {
        if (event.target === dialog && dialog instanceof HTMLDialogElement) dialog.close();
    });
}

/** "Open all" and "close all", and outline links that open the closed section they point to. */
function setUpOutline(form: HTMLFormElement): void {
    const layout = form.closest(".ed-layout");
    if (layout === null) return;
    layout.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const fold = target?.closest<HTMLElement>("[data-fold]")?.dataset["fold"];
        if (fold !== undefined) {
            for (const d of form.querySelectorAll<HTMLDetailsElement>("details.ed-fold")) {
                d.open = fold === "open";
            }
            return;
        }
        const href = target?.closest("a")?.getAttribute("href") ?? "";
        const section = href.startsWith("#") ? document.getElementById(href.slice(1)) : null;
        if (section instanceof HTMLDetailsElement) section.open = true;
    });
}

/**
 * Asks the server how the word would look (nothing is saved) and shows it in the dialog. Without
 * a working dialog the form is sent as a normal preview request instead.
 */
async function showPreview(form: HTMLFormElement): Promise<void> {
    const dialog = document.getElementById("preview-dialog");
    const body = document.getElementById("preview-body");
    if (!(dialog instanceof HTMLDialogElement) || body === null) return fallback(form);
    renameFields(form);
    const data = new FormData(form);
    data.set("intent", "preview");
    try {
        const response = await fetch(location.pathname + location.search, {
            method: "POST",
            body: data,
        });
        const page = new DOMParser().parseFromString(await response.text(), "text/html");
        const content = page.getElementById("preview-content");
        if (!response.ok || content === null) throw new Error("no preview");
        body.replaceChildren(...document.importNode(content, true).childNodes);
        if (!dialog.open) dialog.showModal();
    } catch {
        body.textContent = dialog.dataset["failed"] ?? "";
        if (!dialog.open) dialog.showModal();
    }
}

function fallback(form: HTMLFormElement): void {
    const preview = form.querySelector<HTMLButtonElement>("button[name=intent][value=preview]");
    if (preview) form.requestSubmit(preview);
}

function addItem(form: HTMLFormElement, button: HTMLElement, name: string): void {
    const template = form.querySelector(`#tpl-${name}`);
    const items = button.closest(".ed-list")?.querySelector(":scope > .ed-items");
    if (!(template instanceof HTMLTemplateElement) || items == null) return;
    const clone = template.content.cloneNode(true);
    items.append(clone);
    if (items.lastElementChild !== null) enhanceTags(items.lastElementChild);
    const added = items.lastElementChild?.querySelector<HTMLElement>(
        "input:not([type=hidden]), textarea, select",
    );
    added?.focus();
}

function renameFields(form: HTMLFormElement): void {
    for (const el of form.querySelectorAll<HTMLElement>("[data-field]")) {
        const name = nameOf(el);
        if (name !== null) el.setAttribute("name", name);
    }
}

/** `senses[0][examples][1][text_bn]`, from the item positions around the field. */
function nameOf(el: HTMLElement): string | null {
    const field = el.dataset["field"];
    if (field === undefined) return null;
    const parts = [field];
    let node: Element | null = el.parentElement;
    while (node !== null) {
        if (node.classList.contains("ed-item")) {
            const items = node.parentElement;
            const list = items?.closest<HTMLElement>(".ed-list");
            const key = list?.dataset["list"];
            if (items == null || list == null || key === undefined) return null;
            const index = [...items.children]
                .filter((c) => c.classList.contains("ed-item"))
                .indexOf(node);
            parts.unshift(key, String(index));
            node = list.parentElement;
            continue;
        }
        node = node.parentElement;
    }
    const [head, ...rest] = parts;
    return head + rest.map((p) => `[${p}]`).join("");
}
