import type { Bilingual } from "./labels";

/** Interface text for result and error codes from src/auth/. */
export const MESSAGES: Readonly<Record<string, Bilingual>> = {
    "username.invalid": {
        bn: "ব্যবহারকারী নাম ৩–৩০ অক্ষরের হতে হবে: বাংলা বা ইংরেজি অক্ষর, সংখ্যা, _ বা -।",
        en: "Usernames are 3–30 characters: Bangla or Latin letters, digits, _ or -.",
    },
    "username.taken": { bn: "এই নামটি আগেই নেওয়া হয়েছে।", en: "That username is taken." },
    "email.invalid": { bn: "ইমেইল ঠিকানাটি সঠিক নয়।", en: "Enter a valid email address." },
    "email.taken": {
        bn: "এই ইমেইলে আগেই অ্যাকাউন্ট আছে। পাসওয়ার্ড ভুলে গেলে রিসেট করুন।",
        en: "There's already an account with this email. Reset the password if you forgot it.",
    },
    "password.short": {
        bn: "পাসওয়ার্ড অন্তত ১০ অক্ষরের হতে হবে।",
        en: "Passwords need at least 10 characters.",
    },
    "password.long": {
        bn: "পাসওয়ার্ড ২০০ অক্ষরের বেশি হতে পারবে না।",
        en: "Passwords can have at most 200 characters.",
    },
    "password.same": {
        bn: "পাসওয়ার্ড আর ব্যবহারকারী নাম বা ইমেইল এক হতে পারবে না।",
        en: "The password can't be your username or email.",
    },
    "password.mismatch": { bn: "দুটি পাসওয়ার্ড মেলেনি।", en: "The two passwords don't match." },
    "wrong-password": { bn: "বর্তমান পাসওয়ার্ডটি ভুল।", en: "The current password is wrong." },
    invalid: { bn: "নাম বা পাসওয়ার্ড ভুল।", en: "Wrong username or password." },
    rate: {
        bn: "অনেকবার চেষ্টা করা হয়েছে। ১৫ মিনিট পর আবার চেষ্টা করুন।",
        en: "Too many attempts. Try again in 15 minutes.",
    },
    blocked: { bn: "এই অ্যাকাউন্টটি বন্ধ করা হয়েছে।", en: "This account is blocked." },
    suspended: {
        bn: "এই অ্যাকাউন্টটি সাময়িকভাবে স্থগিত।",
        en: "This account is suspended for now.",
    },
    token: {
        bn: "লিংকটি আর কাজ করছে না। নতুন লিংক চেয়ে নিন।",
        en: "This link no longer works. Ask for a new one.",
    },
    self: { bn: "নিজের অ্যাকাউন্টে এটি করা যায় না।", en: "You can't do this to your own account." },
    rank: {
        bn: "এই অ্যাকাউন্টটি পরিচালনার অনুমতি আপনার নেই।",
        en: "You don't have permission to manage this account.",
    },
    role: {
        bn: "এই ভূমিকা দেওয়ার অনুমতি আপনার নেই।",
        en: "You don't have permission to give this role.",
    },
    "last-superadmin": {
        bn: "শেষ সুপার অ্যাডমিনকে সরানো বা বন্ধ করা যায় না।",
        en: "The last super admin can't be removed or disabled.",
    },
    "not-found": { bn: "অ্যাকাউন্টটি পাওয়া যায়নি।", en: "Account not found." },
    "until.invalid": {
        bn: "স্থগিতের শেষ তারিখ ভবিষ্যতের হতে হবে।",
        en: "The suspension must end in the future.",
    },
    "reason.missing": { bn: "কারণ লিখুন।", en: "Give a reason." },
};

export function message(code: string): Bilingual {
    return MESSAGES[code] ?? { bn: code, en: code };
}
