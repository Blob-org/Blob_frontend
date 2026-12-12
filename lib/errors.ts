import en from "@/messages/en.json";
import { ApiError } from "./api";

// A key of messages/<locale>.json "errors": one per error the backends
// can answer with, plus "network" for a request that never got an answer.
export type ErrorCode = keyof typeof en.errors;

// When the response has no code we know, e.g. a proxy's own error page.
const BY_STATUS: Partial<Record<number, ErrorCode>> = {
    410: "upload_expired",
    413: "file_too_large",
    429: "rate_limited",
    502: "upstream_unavailable",
};

function isErrorCode(value: unknown): value is ErrorCode {
    return typeof value === "string" && Object.hasOwn(en.errors, value);
}

// What went wrong, as a key of "errors": the response's `code`, else its
// status. Null if neither tells; the caller then shows its own fallback
// text. The server's English `error` text is never matched on. Anything
// that isn't an ApiError means the request got no answer.
export function errorCode(error: unknown): ErrorCode | null {
    if (!(error instanceof ApiError)) return "network";
    if (isErrorCode(error.code)) return error.code;
    return BY_STATUS[error.status] ?? null;
}
