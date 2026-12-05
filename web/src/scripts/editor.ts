// The word editor's repeating parts: add from a <template>, move up or down, remove. Field names
// are bracketed paths (`senses[0][examples][1][text_bn]`), rebuilt from the page order on submit,
// so the server reads items in the order shown. Without this script the form still saves.

/** Wires the add, move and remove buttons and renames the fields on submit. */
export function setUpEditor(form: HTMLFormElement): void {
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
}

function addItem(form: HTMLFormElement, button: HTMLElement, name: string): void {
    const template = form.querySelector(`#tpl-${name}`);
    const items = button.closest(".ed-list")?.querySelector(":scope > .ed-items");
    if (!(template instanceof HTMLTemplateElement) || items == null) return;
    const clone = template.content.cloneNode(true);
    items.append(clone);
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
