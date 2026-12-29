/** The checking page: one key for each button, and only one answer for each word shown. */
let answered = false;

document.addEventListener("astro:page-load", () => {
    answered = false;
});

document.addEventListener("keydown", (event) => {
    // A key held down would answer word after word.
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest("input, select, textarea")) return;
    // The key's place, not its letter: with a Bangla keyboard the A key types another letter.
    const button = document.querySelector<HTMLElement>(`.check-page [data-key="${event.code}"]`);
    if (button === null) return;
    event.preventDefault();
    button.click();
});

// Before the router sees it: a second click while the next word loads would answer twice.
document.addEventListener(
    "submit",
    (event) => {
        const form = event.target;
        if (!(form instanceof HTMLFormElement) || form.closest(".check-page") === null) return;
        if (answered) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
        answered = true;
    },
    true,
);
