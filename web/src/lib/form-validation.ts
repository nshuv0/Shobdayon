import type { TextFn } from "../../../src/text/i18n";
import { bnNumber } from "./labels";

export function validationMessages(t: TextFn) {
    return {
        required: t("form.required"),
        named: t("form.validation.named"),
        choose: t("form.validation.choose"),
        confirm: t("errors.confirm"),
        email: t("form.validation.email"),
        url: t("form.validation.url"),
        code: t("form.validation.code"),
        date: t("form.validation.date"),
        earliest: t("form.validation.earliest"),
        minimum: t("form.validation.minimum"),
        minimumNamed: t("form.validation.minimumNamed"),
        maximum: t("form.validation.maximum"),
    };
}

type Constraint = {
    type: string;
    minLength?: number;
    maxLength?: number;
    min?: string;
    name?: string;
    validity: {
        valueMissing?: boolean;
        tooShort?: boolean;
        tooLong?: boolean;
        typeMismatch?: boolean;
        patternMismatch?: boolean;
        badInput?: boolean;
        rangeUnderflow?: boolean;
    };
    validationMessage: string;
};

/** Use the control's own limits so the explanation always matches the rule. */
export function fieldMessage(
    field: Constraint,
    label: string,
    messages: ReturnType<typeof validationMessages>,
    lang: string,
): string {
    const { type, validity } = field;
    const count = (n: number) => (lang === "bn" ? bnNumber(n) : String(n));
    if (validity.valueMissing) {
        if (type === "checkbox") return messages.confirm;
        if (type === "radio" || type.startsWith("select-")) return messages.choose;
        return label ? messages.named.replaceAll("{field}", () => label) : messages.required;
    }
    if (validity.tooShort && field.minLength !== undefined) {
        const template = label ? messages.minimumNamed : messages.minimum;
        return template
            .replaceAll("{count}", count(field.minLength))
            .replaceAll("{field}", () => label);
    }
    if (validity.tooLong && field.maxLength !== undefined)
        return messages.maximum.replaceAll("{count}", count(field.maxLength));
    if (validity.typeMismatch && type === "email") return messages.email;
    if (validity.typeMismatch && type === "url") return messages.url;
    if (validity.patternMismatch && (field.name === "id" || field.name === "code"))
        return messages.code;
    if (type === "date") {
        if (validity.badInput) return messages.date;
        if (validity.rangeUnderflow && field.min)
            return messages.earliest.replaceAll(
                "{date}",
                new Intl.DateTimeFormat(lang, {
                    dateStyle: "long",
                    timeZone: "UTC",
                }).format(new Date(field.min)),
            );
    }
    return field.validationMessage;
}
