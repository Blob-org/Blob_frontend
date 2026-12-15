import { expect, test } from "bun:test";
import en from "@/messages/en.json";
import { ApiError } from "./api";
import { errorCode } from "./errors";
import { formatBytes } from "./format";
import { LOCALES, matchAcceptLanguage, resolveLocale } from "./locale";

// "auth.login.title", ... for every message in a catalog.
function keys(messages: object, prefix = ""): string[] {
    return Object.entries(messages).flatMap(([key, value]) =>
        typeof value === "object"
            ? keys(value, `${prefix}${key}.`)
            : [`${prefix}${key}`],
    );
}

// "{size}" and "{name}" placeholders, which every translation must keep.
const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

test("every locale has the same messages and placeholders as en", async () => {
    const enKeys = keys(en).sort();
    const lookup = (messages: object, key: string) =>
        key
            .split(".")
            .reduce<unknown>(
                (node, part) => (node as Record<string, unknown>)[part],
                messages,
            ) as string;
    for (const locale of LOCALES) {
        const messages = (await import(`@/messages/${locale}.json`)).default;
        expect(keys(messages).sort()).toEqual(enKeys);
        for (const key of enKeys) {
            expect(placeholders(lookup(messages, key))).toEqual(
                placeholders(lookup(en, key)),
            );
        }
    }
});

test("matchAcceptLanguage picks the highest-ranked supported language", () => {
    expect(matchAcceptLanguage("es-ES,es;q=0.9,en;q=0.8")).toBe("es");
    expect(matchAcceptLanguage("it-IT,it;q=0.9,en;q=0.8,es;q=0.7")).toBe("en");
    expect(matchAcceptLanguage("fr-CA,fr;q=0.9,en;q=0.8")).toBe("fr");
    expect(matchAcceptLanguage("de-AT")).toBe("de");
    expect(matchAcceptLanguage("sr-Latn-RS,sr;q=0.9")).toBe("sr");
    expect(matchAcceptLanguage("en;q=0.5, es-MX")).toBe("es");
    expect(matchAcceptLanguage("es;q=0, en")).toBe("en");
    expect(matchAcceptLanguage("it, pt")).toBeNull();
    expect(matchAcceptLanguage(null)).toBeNull();
});

test("resolveLocale prefers the cookie, then the header, then en", () => {
    expect(resolveLocale("es", "en")).toBe("es");
    expect(resolveLocale("xx", "es")).toBe("es");
    expect(resolveLocale(undefined, "it")).toBe("en");
    expect(resolveLocale("sr", "de")).toBe("sr");
});

test("errorCode prefers the response's code, then its status", () => {
    expect(errorCode(new ApiError("x", 401, false, "wrong_password"))).toBe(
        "wrong_password",
    );
    // The English text alone means nothing to the UI.
    // The code wins over the status fallback (429 -> rate_limited).
    expect(errorCode(new ApiError("x", 429, false, "login_backoff"))).toBe(
        "login_backoff",
    );
    expect(errorCode(new ApiError("Invalid code", 401))).toBeNull();
    expect(errorCode(new ApiError("File is larger than 5 bytes", 413))).toBe(
        "file_too_large",
    );
    // Over the storage quota is a 413 too, but says so with its code.
    expect(
        errorCode(
            new ApiError(
                "Storage quota exceeded",
                413,
                false,
                "quota_exceeded",
            ),
        ),
    ).toBe("quota_exceeded");
    expect(errorCode(new ApiError("x", 400, false, "no_such_code"))).toBeNull();
    expect(errorCode(new TypeError("Failed to fetch"))).toBe("network");
});

test("formatBytes uses the locale's decimal separator", () => {
    expect(formatBytes(1536, "es")).toBe("1,5 KB");
    expect(formatBytes(1024 * 1024 * 1.25, "en")).toBe("1.3 MB");
    expect(formatBytes(12345, "es")).toBe("12,1 KB");
    expect(formatBytes(1536, "de")).toBe("1,5 KB");
    expect(formatBytes(1536, "fr")).toBe("1,5 KB");
    expect(formatBytes(1536, "sr")).toBe("1,5 KB");
});
