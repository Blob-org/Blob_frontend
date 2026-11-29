// The languages the UI is translated into. Each needs messages/<locale>.json.
export const LOCALES = ["en", "es", "de", "fr", "sr"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

// Set by the language switcher; wins over the browser's languages.
export const LOCALE_COOKIE = "locale";

// Names shown in the language switcher, each in its own language.
export const LOCALE_NAMES: Record<Locale, string> = {
    en: "English",
    es: "Español",
    de: "Deutsch",
    fr: "Français",
    // Cyrillic, the official script and what Intl uses for "sr".
    sr: "Српски",
};

export function isLocale(value: unknown): value is Locale {
    return LOCALES.includes(value as Locale);
}

// "es-ES,es;q=0.9,en;q=0.8" -> "es". Picks the supported language the browser
// ranks highest, matching on the language part only ("es-MX" -> "es").
export function matchAcceptLanguage(header: string | null): Locale | null {
    if (!header) return null;
    const ranked = header
        .split(",")
        .map((part, index) => {
            const [tag = "", ...params] = part.trim().split(";");
            const q = params
                .map((param) => param.trim())
                .find((param) => param.startsWith("q="));
            const quality = q ? Number(q.slice(2)) : 1;
            return {
                language: tag.trim().toLowerCase().split("-")[0],
                quality: Number.isFinite(quality) ? quality : 0,
                index,
            };
        })
        .filter((entry) => entry.quality > 0)
        .sort((a, b) => b.quality - a.quality || a.index - b.index);
    return ranked.map((entry) => entry.language).find(isLocale) ?? null;
}

// The cookie first, then the browser's languages, then English.
export function resolveLocale(
    cookie: string | undefined,
    acceptLanguage: string | null,
): Locale {
    if (isLocale(cookie)) return cookie;
    return matchAcceptLanguage(acceptLanguage) ?? DEFAULT_LOCALE;
}
