/** The "Close report" menu: choosing a reason asks before the report closes. */
document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const reason = target?.closest<HTMLButtonElement>(".report-close button") ?? null;
    if (reason !== null) ask(event, reason);
    else if (target?.closest(".report-close") == null) shut();
});

document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") shut();
});

/** Without a working dialog the button sends its reason straight away. */
function ask(event: Event, button: HTMLButtonElement): void {
    const dialog = document.getElementById("close-dialog");
    const title = document.getElementById("close-dialog-title");
    const chosen = dialog?.querySelector<HTMLInputElement>("input[name=reason]");
    if (!(dialog instanceof HTMLDialogElement) || title === null || chosen == null) return;
    event.preventDefault();
    title.textContent = button.dataset["question"] ?? "";
    chosen.value = button.value;
    // The dialog gives focus back to where it was: the menu's button, not a choice now hidden.
    button.closest("details")?.querySelector("summary")?.focus();
    shut();
    dialog.showModal();
}

/** Closes the menu. Focus goes to its button, so the keyboard is not left on a hidden choice. */
function shut(): void {
    const menu = document.querySelector<HTMLDetailsElement>(".report-close[open]");
    if (menu === null) return;
    if (menu.contains(document.activeElement)) menu.querySelector("summary")?.focus();
    menu.open = false;
}
