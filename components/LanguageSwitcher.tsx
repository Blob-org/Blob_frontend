"use client";

import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { LOCALE_COOKIE, LOCALE_NAMES, LOCALES } from "@/lib/locale";

// Saves the choice in a cookie (read by i18n/request.ts) and re-renders the
// page in the new language. Client state, like the access token, is kept.
export function LanguageSwitcher() {
    const t = useTranslations("common");
    const locale = useLocale();
    const router = useRouter();

    return (
        <label className="language">
            <span className="muted">{t("language")}</span>
            <select
                value={locale}
                onChange={(event) => {
                    // biome-ignore lint/suspicious/noDocumentCookie: a plain preference cookie the server reads; no secrets
                    document.cookie = `${LOCALE_COOKIE}=${event.target.value}; path=/; max-age=31536000; samesite=lax`;
                    router.refresh();
                }}
            >
                {LOCALES.map((option) => (
                    <option key={option} value={option}>
                        {LOCALE_NAMES[option]}
                    </option>
                ))}
            </select>
        </label>
    );
}
