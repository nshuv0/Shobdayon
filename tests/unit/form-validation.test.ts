import { expect, test } from "bun:test";
import bn from "../../locales/bn.json";
import en from "../../locales/en.json";
import { fieldMessage, validationMessages } from "../../web/src/lib/form-validation";

function messages(lang: "bn" | "en") {
    const { form, errors } = lang === "bn" ? bn : en;
    const texts = new Map(
        Object.entries(form.validation).map(([name, value]) => [`form.validation.${name}`, value]),
    );
    texts.set("errors.confirm", errors.confirm);
    texts.set("form.required", form.required);
    return validationMessages((key) => texts.get(key) ?? key);
}

const english = messages("en");
const base = { type: "text", validationMessage: "Browser explanation" };

test("short usernames name the field and show its actual minimum in both languages", () => {
    const input = { ...base, minLength: 3, validity: { tooShort: true } };
    expect(fieldMessage(input, "Username", english, "en")).toBe(
        "“Username” must be at least 3 characters long.",
    );
    expect(fieldMessage(input, bn.form.username, messages("bn"), "bn")).toContain("অন্তত ৩টি অক্ষর");
    expect(
        fieldMessage({ ...input, type: "password", minLength: 10 }, "New password", english, "en"),
    ).toContain("at least 10 characters");
    expect(
        fieldMessage({ ...base, maxLength: 200, validity: { tooLong: true } }, "", english, "en"),
    ).toContain("200 characters");
});

test("missing values distinguish text fields, confirmations and choices", () => {
    const missing = { ...base, validity: { valueMissing: true } };
    expect(fieldMessage(missing, "Email", english, "en")).toBe("“Email” is required.");
    expect(fieldMessage({ ...missing, type: "checkbox" }, "", english, "en")).toBe(
        en.errors.confirm,
    );
    for (const type of ["radio", "select-one"]) {
        expect(fieldMessage({ ...missing, type }, "", english, "en")).toBe(
            en.form.validation.choose,
        );
    }
});

test("format errors explain email, URL, code and date constraints", () => {
    const mismatch = { ...base, validity: { typeMismatch: true } };
    expect(fieldMessage({ ...mismatch, type: "email" }, "", english, "en")).toContain(
        "name@example.com",
    );
    expect(fieldMessage({ ...mismatch, type: "url" }, "", english, "en")).toContain("https://");
    const pattern = { ...base, validity: { patternMismatch: true } };
    for (const name of ["id", "code"])
        expect(fieldMessage({ ...pattern, name }, "", english, "en")).toContain("hyphens");
    expect(fieldMessage(pattern, "", english, "en")).toBe(base.validationMessage);
    const date = { ...base, type: "date", min: "2026-12-29" };
    expect(
        fieldMessage({ ...date, validity: { rangeUnderflow: true } }, "", english, "en"),
    ).toContain("December 29, 2026");
    expect(fieldMessage({ ...date, validity: { badInput: true } }, "", english, "en")).toBe(
        en.form.validation.date,
    );
});
