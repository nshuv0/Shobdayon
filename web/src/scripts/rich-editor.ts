// The rich text editor (Tiptap). The page's text lives in a hidden field as JSON; the server
// checks it again and keeps only what it allows (src/content/doc.ts). Only these blocks and
// marks are switched on, so the editor cannot make anything the server would refuse.
import { type Content, Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";

type Command =
    | "bold"
    | "italic"
    | "underline"
    | "h2"
    | "h3"
    | "bulletList"
    | "orderedList"
    | "quote";

let current: Editor | undefined;

/** Starts the editor inside `root`; the previous one (from the page before) is closed first. */
export function setUpRichEditor(root: HTMLElement): void {
    // The page-load event can arrive twice for one page; the editor starts once per element.
    if (root.dataset["started"] === "1") return;
    root.dataset["started"] = "1";
    current?.destroy();
    const surface = root.querySelector<HTMLElement>(".rich-surface");
    const field = root.querySelector<HTMLInputElement>("input[name=doc]");
    if (!surface || !field) return;

    let initial: Content = "";
    try {
        const doc = JSON.parse(field.value) as { content?: unknown[] };
        if (Array.isArray(doc.content) && doc.content.length > 0) initial = doc as Content;
    } catch {
        // An unreadable field starts the page empty.
    }

    const editor = new Editor({
        element: surface,
        content: initial,
        extensions: [
            StarterKit.configure({
                heading: { levels: [2, 3, 4] },
                code: false,
                codeBlock: false,
                strike: false,
                link: {
                    openOnClick: false,
                    autolink: false,
                    protocols: ["http", "https", "mailto"],
                },
            }),
        ],
        editorProps: {
            attributes: {
                class: "doc",
                role: "textbox",
                "aria-multiline": "true",
                "aria-label": root.dataset["label"] ?? "",
            },
        },
        onUpdate: ({ editor: e }) => {
            field.value = JSON.stringify(e.getJSON());
        },
        onTransaction: () => markActive(root, editor),
    });
    current = editor;
    markActive(root, editor);

    const bar = root.querySelector<HTMLElement>(".rich-linkbar");
    const address = bar?.querySelector<HTMLInputElement>("input");
    root.querySelector(".rich-toolbar")?.addEventListener("click", (event) => {
        const button = event.target instanceof Element ? event.target.closest("button") : null;
        const name = button?.dataset["cmd"];
        if (!button || !name) return;
        event.preventDefault();
        if (name === "link") {
            if (!bar || !address) return;
            bar.hidden = !bar.hidden;
            if (!bar.hidden) {
                address.value = (editor.getAttributes("link")["href"] as string | undefined) ?? "";
                address.focus();
            }
            return;
        }
        run(editor, name);
    });
    bar?.addEventListener("click", (event) => {
        const button = event.target instanceof Element ? event.target.closest("button") : null;
        const action = button?.dataset["link"];
        if (!button || !address) return;
        event.preventDefault();
        if (action === "apply") applyLink(editor, address.value);
        else if (action === "remove")
            editor.chain().focus().extendMarkRange("link").unsetLink().run();
        if (bar) bar.hidden = true;
        editor.commands.focus();
    });
    address?.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        bar?.querySelector<HTMLButtonElement>("[data-link=apply]")?.click();
    });
    field.value = JSON.stringify(editor.getJSON());
}

function run(editor: Editor, name: string): void {
    const chain = editor.chain().focus();
    switch (name as Command | "undo" | "redo") {
        case "bold":
            chain.toggleBold().run();
            break;
        case "italic":
            chain.toggleItalic().run();
            break;
        case "underline":
            chain.toggleUnderline().run();
            break;
        case "h2":
            chain.toggleHeading({ level: 2 }).run();
            break;
        case "h3":
            chain.toggleHeading({ level: 3 }).run();
            break;
        case "bulletList":
            chain.toggleBulletList().run();
            break;
        case "orderedList":
            chain.toggleOrderedList().run();
            break;
        case "quote":
            chain.toggleBlockquote().run();
            break;
        case "undo":
            chain.undo().run();
            break;
        case "redo":
            chain.redo().run();
            break;
    }
}

/** Adds a link to the selected text (or inserts the address as the text when nothing is selected). */
function applyLink(editor: Editor, typed: string): void {
    let href = typed.trim();
    if (href === "") return;
    // A bare "example.org" means a web address; mail and site-internal links are kept as typed.
    if (!/^(https?:\/\/|mailto:|\/)/u.test(href)) href = `https://${href}`;
    if (editor.state.selection.empty && !editor.isActive("link")) {
        editor
            .chain()
            .focus()
            .insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] })
            .run();
    } else {
        editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    }
}

function markActive(root: HTMLElement, editor: Editor): void {
    const active: Record<string, boolean> = {
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        underline: editor.isActive("underline"),
        h2: editor.isActive("heading", { level: 2 }),
        h3: editor.isActive("heading", { level: 3 }),
        bulletList: editor.isActive("bulletList"),
        orderedList: editor.isActive("orderedList"),
        quote: editor.isActive("blockquote"),
        link: editor.isActive("link"),
    };
    for (const button of root.querySelectorAll<HTMLButtonElement>(".rich-toolbar [data-cmd]")) {
        const name = button.dataset["cmd"] ?? "";
        if (name in active) button.setAttribute("aria-pressed", String(active[name]));
    }
    root.querySelector<HTMLButtonElement>("[data-cmd=undo]")?.toggleAttribute(
        "disabled",
        !editor.can().undo(),
    );
    root.querySelector<HTMLButtonElement>("[data-cmd=redo]")?.toggleAttribute(
        "disabled",
        !editor.can().redo(),
    );
}
