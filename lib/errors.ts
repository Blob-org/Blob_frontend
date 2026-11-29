import en from "@/messages/en.json";
import { ApiError } from "./api";

// A key of messages/<locale>.json "errors": one per error the backends
// can answer with, plus "network" for a request that never got an answer.
export type ErrorCode = keyof typeof en.errors;

// The backends' current English `error` texts, for responses that don't carry
// a `code` yet. Remove an entry once its service sends `code`.
const LEGACY_MESSAGES: Record<string, ErrorCode> = {
    "Too many requests": "rate_limited",
    "Invalid email": "invalid_email",
    "Password must be 8-256 characters": "invalid_password_length",
    "Email already registered": "email_taken",
    "Invalid email or password": "invalid_credentials",
    "Your sign-in expired. Sign in again.": "mfa_token_expired",
    "Invalid code": "invalid_code",
    "Wrong password": "wrong_password",
    "MFA is already on": "mfa_already_on",
    "MFA is not on": "mfa_not_on",
    "Start with /mfa/setup": "mfa_setup_required",
    Unauthorized: "unauthorized",
    "Not logged in": "unauthorized",
    "Session expired": "session_expired",
    "Could not erase your data, try again": "erase_failed",
    "Internal server error": "internal_error",
    "Missing 'file' field": "missing_file",
    "Not found": "not_found",
    "Storage unavailable": "storage_unavailable",
    "Upstream unavailable": "upstream_unavailable",
};

// When neither a code nor a known text says what went wrong.
const BY_STATUS: Partial<Record<number, ErrorCode>> = {
    413: "file_too_large",
    429: "rate_limited",
    502: "upstream_unavailable",
};

function isErrorCode(value: unknown): value is ErrorCode {
    return typeof value === "string" && Object.hasOwn(en.errors, value);
}

// What went wrong, as a key of "errors": the response's `code`, else its
// known English text, else its status. Null if none of those tell; the
// caller then shows its own fallback text. Anything that isn't an ApiError
// means the request got no answer.
export function errorCode(error: unknown): ErrorCode | null {
    if (!(error instanceof ApiError)) return "network";
    if (isErrorCode(error.code)) return error.code;
    return LEGACY_MESSAGES[error.message] ?? BY_STATUS[error.status] ?? null;
}
