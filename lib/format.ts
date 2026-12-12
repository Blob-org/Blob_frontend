const UNITS = ["B", "KB", "MB", "GB"];

// 1536 -> "1.5 KB" (or "1,5 KB" in "es"). Powers of 1024, one decimal above
// bytes, with the locale's decimal separator.
export function formatBytes(bytes: number, locale = "en"): string {
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < UNITS.length - 1) {
        value /= 1024;
        unit++;
    }
    const number = new Intl.NumberFormat(locale, {
        maximumFractionDigits: unit === 0 ? 0 : 1,
        useGrouping: false,
    }).format(value);
    return `${number} ${UNITS[unit]}`;
}

export function formatDate(iso: string, locale = "en"): string {
    return new Date(iso).toLocaleString(locale, {
        dateStyle: "medium",
        timeStyle: "short",
    });
}

// Same default as blob_storage's MAX_UPLOAD_BYTES: files up to this go up
// in one form POST, larger ones straight to S3 in parts. The server still
// decides, and corrects the cutoff if it differs.
export const MAX_UPLOAD_BYTES = Number(
    process.env.NEXT_PUBLIC_MAX_UPLOAD_BYTES ?? 25 * 1024 * 1024,
);

// Same default as blob_storage's MAX_MULTIPART_BYTES: the largest file.
export const MAX_FILE_BYTES = Number(
    process.env.NEXT_PUBLIC_MAX_FILE_BYTES ?? 5 * 1024 * 1024 * 1024,
);
