import { describe, expect, test } from "bun:test";
import { keepWikidataBengali, keepWiktextractBengali, readLines } from "../../src/import/fetch";

describe("fetch filters", () => {
    test("keeps compact and spaced wiktextract Bengali lines only", () => {
        const bn = '{"word":"মাথা","lang_code":"bn"}';
        expect(keepWiktextractBengali(bn)).toBe(bn);
        expect(keepWiktextractBengali('{"word": "x", "lang_code": "bn"}')).not.toBeNull();
        expect(keepWiktextractBengali('{"word":"head","lang_code":"en"}')).toBeNull();
        // Mentions "bn" elsewhere but is not a Bengali record.
        expect(
            keepWiktextractBengali('{"lang_code":"en","note":"\\"lang_code\\":\\"bn\\""}'),
        ).toBeNull();
    });

    test("keeps Wikidata Bengali lexemes and strips the trailing comma", () => {
        const line = '{"type":"lexeme","id":"L1","language":"Q9610"},';
        expect(keepWikidataBengali(line)).toBe('{"type":"lexeme","id":"L1","language":"Q9610"}');
        expect(keepWikidataBengali('{"type":"lexeme","language":"Q1860"},')).toBeNull();
        expect(keepWikidataBengali("[")).toBeNull();
    });

    test("readLines splits across chunk boundaries", async () => {
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
            start(c) {
                c.enqueue(enc.encode("ab\nc"));
                c.enqueue(enc.encode("d\n"));
                c.enqueue(enc.encode("e"));
                c.close();
            },
        });
        const lines: string[] = [];
        for await (const l of readLines(stream)) lines.push(l);
        expect(lines).toEqual(["ab", "cd", "e"]);
    });
});
