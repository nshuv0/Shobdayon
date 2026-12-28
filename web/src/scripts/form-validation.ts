import { fieldMessage } from "../lib/form-validation";

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function isControl(el: EventTarget | null): el is Control {
    return (
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement
    );
}

// The browser's own "fill out this field" bubble is replaced by a message under the
// field, in the site's language. The form is still stopped; only the bubble is not shown.
const notes = new WeakMap<Element, HTMLElement>();
let nextId = 0;
let focused = false;
function errorTarget(el: Control) {
    if (el.type === "radio") return el.closest("fieldset") ?? el;
    return el;
}

document.addEventListener(
    "invalid",
    (event) => {
        const el = event.target;
        if (!isControl(el)) return;
        const data = document.body.dataset["validation"];
        if (!data) return;
        const label = el.labels?.[0];
        const name =
            el.getAttribute("aria-label") ??
            label?.querySelector(".label")?.textContent ??
            (label?.htmlFor ? label.textContent : "");
        const text = fieldMessage(
            el,
            name?.trim() ?? "",
            JSON.parse(data),
            document.documentElement.lang,
        );
        event.preventDefault();
        const target = errorTarget(el);
        let note = notes.get(target);
        if (!note) {
            note = document.createElement("p");
            note.id = `field-error-${++nextId}`;
            note.className = "field-error";
            note.setAttribute("role", "alert");
            const anchor = el.type === "checkbox" ? (el.closest("label") ?? el) : target;
            anchor.insertAdjacentElement("afterend", note);
            notes.set(target, note);
        }
        if (note.textContent !== text) note.textContent = text;
        target.setAttribute("aria-invalid", "true");
        target.setAttribute("aria-errormessage", note.id);
        if (!focused) {
            focused = true;
            el.focus();
            setTimeout(() => {
                focused = false;
            });
        }
    },
    true,
);
const clearError = (event: Event) => {
    const el = event.target;
    if (!isControl(el)) return;
    const target = errorTarget(el);
    const note = notes.get(target);
    if (!note) return;
    target.removeAttribute("aria-invalid");
    target.removeAttribute("aria-errormessage");
    note.remove();
    notes.delete(target);
};
document.addEventListener("input", clearError);
document.addEventListener("change", clearError);
