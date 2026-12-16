// Chips for a comma-separated field. The field stays the real form input (it becomes hidden and
// keeps its name and value), so saving works as before and the page still works without this
// script. `data-tags="choices"` accepts only the listed values (`data-choices`, shown by name);
// `data-tags="words"` accepts any word and suggests dictionary words while typing.

type Choice = { value: string; label: string; retired?: boolean };

/** Turns every plain `input[data-tags]` under `root` into a chip input. */
export function enhanceTags(root: ParentNode): void {
    for (const input of root.querySelectorAll<HTMLInputElement>("input[data-tags]")) {
        if (input.dataset["tagsReady"] === undefined) setUp(input);
    }
}

let counter = 0;

function setUp(input: HTMLInputElement): void {
    input.dataset["tagsReady"] = "";
    const mode = input.dataset["tags"] === "choices" ? "choices" : "words";
    const choices = parseChoices(input.dataset["choices"]);
    const nameOf = (value: string): string =>
        choices.find((c) => c.value === value)?.label ?? value;
    let values = split(input.value);

    const box = document.createElement("div");
    box.className = "tags";
    const typed = document.createElement("input");
    typed.type = "text";
    typed.className = "tags-input";
    typed.lang = input.lang;
    typed.setAttribute(
        "aria-label",
        input.closest("label")?.querySelector(".label")?.textContent ?? "",
    );
    const list = document.createElement("datalist");
    list.id = `tags-${counter++}`;
    typed.setAttribute("list", list.id);
    if (mode === "choices") {
        // A retired choice keeps its name on a word that has it but is not offered again.
        for (const c of choices) if (c.retired !== true) list.append(new Option(c.label, c.label));
    }
    input.type = "hidden";
    input.after(box, list);

    const removeLabel = input.dataset["remove"] ?? "×";
    const render = (): void => {
        box.replaceChildren(
            ...values.map((value) => {
                const chip = document.createElement("span");
                chip.className = "tag";
                chip.textContent = nameOf(value);
                const x = document.createElement("button");
                x.type = "button";
                x.className = "tag-x";
                x.textContent = "×";
                x.title = removeLabel;
                x.setAttribute("aria-label", `${removeLabel}: ${nameOf(value)}`);
                x.addEventListener("click", () => {
                    values = values.filter((v) => v !== value);
                    sync();
                    typed.focus();
                });
                chip.append(x);
                return chip;
            }),
            typed,
        );
    };
    const sync = (): void => {
        input.value = values.join(",");
        render();
    };
    const add = (raw: string): boolean => {
        const text = raw.trim();
        if (text === "") return true;
        const value =
            mode === "choices"
                ? choices.find(
                      (c) =>
                          c.retired !== true &&
                          (c.label === text || c.value === text.toLowerCase()),
                  )?.value
                : text;
        if (value === undefined) return false;
        if (!values.includes(value)) values.push(value);
        return true;
    };
    const commit = (): void => {
        const parts = typed.value.split(",");
        const rejected = parts.filter((p) => !add(p));
        typed.value = rejected.join(",");
        typed.classList.toggle("tags-bad", rejected.length > 0);
        sync();
        if (rejected.length > 0) typed.focus();
    };

    typed.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === ",") {
            event.preventDefault(); // Enter must not submit the form
            commit();
        } else if (event.key === "Backspace" && typed.value === "" && values.length > 0) {
            values = values.slice(0, -1);
            sync();
            typed.focus();
        }
    });
    typed.addEventListener("blur", commit);
    typed.addEventListener("paste", () => setTimeout(commit));
    box.addEventListener("click", (event) => {
        if (event.target === box) typed.focus();
    });
    if (mode === "words") suggest(typed, list);
    render();
}

/** Fills the datalist with dictionary words that start like what is typed. */
function suggest(typed: HTMLInputElement, list: HTMLDataListElement): void {
    let timer: number | undefined;
    typed.addEventListener("input", () => {
        window.clearTimeout(timer);
        const q = typed.value.trim();
        if (q.length < 2 || q.includes(",")) return;
        timer = window.setTimeout(async () => {
            try {
                const response = await fetch(`/api/search.json?q=${encodeURIComponent(q)}`);
                const rows: unknown = await response.json();
                if (!Array.isArray(rows)) return;
                list.replaceChildren(
                    ...rows.flatMap((row): HTMLOptionElement[] =>
                        Array.isArray(row) && typeof row[0] === "string"
                            ? [new Option(row[0])]
                            : [],
                    ),
                );
            } catch {
                // Suggestions are a convenience; typing a word always works.
            }
        }, 200);
    });
}

function split(value: string): string[] {
    return value
        .split(",")
        .map((v) => v.trim())
        .filter((v, i, all) => v !== "" && all.indexOf(v) === i);
}

function parseChoices(json: string | undefined): Choice[] {
    try {
        const data: unknown = JSON.parse(json ?? "[]");
        return Array.isArray(data)
            ? data.flatMap((c): Choice[] =>
                  typeof c?.value === "string" && typeof c?.label === "string" ? [c] : [],
              )
            : [];
    } catch {
        return [];
    }
}
