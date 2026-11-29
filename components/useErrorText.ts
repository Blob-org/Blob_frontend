"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCallback } from "react";
import type { ErrorCode } from "@/lib/errors";
import { formatBytes, MAX_UPLOAD_BYTES } from "@/lib/format";

// Turns an error code into text in the user's language.
export function useErrorText() {
    const t = useTranslations("errors");
    const locale = useLocale();
    return useCallback(
        (code: ErrorCode) =>
            t(code, { size: formatBytes(MAX_UPLOAD_BYTES, locale) }),
        [t, locale],
    );
}
