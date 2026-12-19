// Calls /api/* on the page's own origin. This app's server forwards those to
// api_gateway (see next.config.ts), which routes /api/auth/* to auth_service
// and /api/blob/* to blob_storage.
//
// The access token lives only in this closure (memory), as auth_service
// requires; the refresh token is an httpOnly cookie the browser sends itself.

export type User = { id: string; email: string; mfaEnabled: boolean };

// With MFA on, the password alone doesn't sign in: the caller finishes with
// loginMfa(mfaToken, code).
export type LoginResult =
    | { mfaRequired: false }
    | { mfaRequired: true; mfaToken: string };

export type MfaSetup = { secret: string; otpauthUrl: string };

export type StoredFile = {
    id: string;
    ownerId: string;
    name: string;
    size: number;
    type: string;
    sha256: string;
    createdAt: string;
};

// A direct-to-S3 multipart upload in progress (blob_storage ADR 0012).
export type Upload = {
    id: string;
    fileId: string;
    name: string;
    size: number;
    type: string;
    sha256: string;
    partSize: number;
    partCount: number;
    createdAt: string;
    expiresAt: string;
};

export type UploadedPart = { partNumber: number; etag: string; size: number };

// A presigned S3 URL for one PUT of exactly `size` bytes.
export type PartUrl = { partNumber: number; size: number; url: string };

export type DownloadLink = {
    url: string;
    expiresAt: string;
    name: string;
    size: number;
    type: string;
    sha256: string;
};

export class ApiError extends Error {
    constructor(
        message: string,
        readonly status: number,
        // Set by POST /login/mfa when the sign-in must start over.
        readonly restart = false,
        // Machine-readable reason, e.g. "invalid_code". The UI shows text
        // for it in the user's language (lib/errors.ts); `message` is the
        // server's English text.
        readonly code?: string,
        // The rest of the error body, e.g. `maxUploadBytes`.
        readonly details: Record<string, unknown> = {},
    ) {
        super(message);
        this.name = "ApiError";
    }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export function createApi({
    baseUrl,
    fetch = globalThis.fetch,
}: {
    baseUrl: string;
    fetch?: Fetch;
}) {
    let accessToken: string | null = null;
    let refreshing: Promise<boolean> | null = null;

    async function send(path: string, init: RequestInit = {}) {
        const headers = new Headers(init.headers);
        if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
        return fetch(`${baseUrl}${path}`, {
            ...init,
            headers,
            // Sends and stores the refresh cookie.
            credentials: "include",
        });
    }

    async function errorFrom(response: Response): Promise<ApiError> {
        const body = await response.json().catch(() => null);
        const message =
            typeof body?.error === "string"
                ? body.error
                : `Request failed (${response.status})`;
        return new ApiError(
            message,
            response.status,
            body?.restart === true,
            typeof body?.code === "string" ? body.code : undefined,
            body && typeof body === "object" ? body : {},
        );
    }

    async function json<T>(response: Response): Promise<T> {
        if (!response.ok) throw await errorFrom(response);
        return response.json() as Promise<T>;
    }

    // Swaps the refresh cookie for a new access token. auth_service rotates
    // the cookie on every refresh and revokes all sessions if an old one is
    // reused, so concurrent callers must share a single request.
    function refresh(): Promise<boolean> {
        refreshing ??= (async () => {
            try {
                const response = await send("/api/auth/refresh", {
                    method: "POST",
                });
                if (!response.ok) {
                    accessToken = null;
                    return false;
                }
                accessToken = (await response.json()).accessToken;
                return true;
            } finally {
                refreshing = null;
            }
        })();
        return refreshing;
    }

    // For calls that need a token: on 401 (expired token) refresh once and
    // retry.
    async function authed(path: string, init: RequestInit = {}) {
        let response = await send(path, init);
        if (response.status === 401 && (await refresh())) {
            response = await send(path, init);
        }
        if (response.status === 401) accessToken = null;
        return response;
    }

    // For calls where auth_service answers a wrong password or code with
    // 401: `authed` would take that for an expired session and sign the user
    // out. These start from a fresh token and are sent once.
    async function sendFresh(path: string, init: RequestInit) {
        if (!(await refresh())) {
            throw new ApiError(
                "Your session has expired.",
                401,
                false,
                "session_expired",
            );
        }
        const response = await send(path, init);
        if (!response.ok) throw await errorFrom(response);
        return response;
    }

    const jsonInit = (method: string, body: unknown): RequestInit => ({
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });

    function postJson(path: string, body: unknown) {
        return send(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
    }

    return {
        get isSignedIn() {
            return accessToken !== null;
        },

        refresh,

        // Creates the account; it can't sign in until the email is
        // confirmed with the link auth_service sends.
        async register(
            email: string,
            password: string,
        ): Promise<{ id: string; email: string; emailSent: boolean }> {
            return json(
                await postJson("/api/auth/register", { email, password }),
            );
        },

        // The token from the link in the verification email, with the
        // password chosen at sign-up: auth_service won't confirm without it.
        async verifyEmail(token: string, password: string): Promise<void> {
            await json(
                await postJson("/api/auth/verify-email", { token, password }),
            );
        },

        // Always succeeds when the request got through, whether or not the
        // address has an account, so it reveals nothing.
        async resendVerification(email: string): Promise<void> {
            await json(
                await postJson("/api/auth/verify-email/resend", { email }),
            );
        },

        // Always succeeds when the request got through, whether or not the
        // address has an account, so it reveals nothing.
        async forgotPassword(email: string): Promise<void> {
            await json(await postJson("/api/auth/password/forgot", { email }));
        },

        // Sets a new password with the token from the reset email. Signs the
        // account out everywhere; the user signs in again afterwards.
        async resetPassword(token: string, password: string): Promise<void> {
            await json(
                await postJson("/api/auth/password/reset", { token, password }),
            );
        },

        async login(email: string, password: string): Promise<LoginResult> {
            const body = await json<
                | { accessToken: string }
                | { mfaRequired: true; mfaToken: string }
            >(await postJson("/api/auth/login", { email, password }));
            if ("mfaToken" in body) {
                return { mfaRequired: true, mfaToken: body.mfaToken };
            }
            accessToken = body.accessToken;
            return { mfaRequired: false };
        },

        // The second login step: a code from the authenticator app or a
        // recovery code. ApiError.restart means log in again from the start.
        async loginMfa(mfaToken: string, code: string): Promise<void> {
            const body = await json<{ accessToken: string }>(
                await postJson("/api/auth/login/mfa", { mfaToken, code }),
            );
            accessToken = body.accessToken;
        },

        async mfaSetup(): Promise<MfaSetup> {
            return json<MfaSetup>(
                await authed("/api/auth/mfa/setup", { method: "POST" }),
            );
        },

        // Returns the recovery codes; the server shows them only this once.
        async mfaEnable(code: string): Promise<string[]> {
            const response = await sendFresh(
                "/api/auth/mfa/enable",
                jsonInit("POST", { code }),
            );
            return (await response.json()).recoveryCodes;
        },

        async mfaDisable(password: string, code: string): Promise<void> {
            await sendFresh(
                "/api/auth/mfa/disable",
                jsonInit("POST", { password, code }),
            );
        },

        async logout(): Promise<void> {
            try {
                await send("/api/auth/logout", { method: "POST" });
            } finally {
                accessToken = null;
            }
        },

        async me(): Promise<User> {
            return json<User>(await authed("/api/auth/me"));
        },

        async listFiles(): Promise<StoredFile[]> {
            const body = await json<{ files: StoredFile[] }>(
                await authed("/api/blob/files"),
            );
            return body.files;
        },

        async uploadFile(file: File): Promise<StoredFile> {
            const form = new FormData();
            form.set("file", file);
            return json<StoredFile>(
                await authed("/api/blob/upload", {
                    method: "POST",
                    body: form,
                }),
            );
        },

        // For files over the form upload's limit. Answers 400 with
        // `maxUploadBytes` when the file is small enough for uploadFile.
        async startUpload(file: {
            name: string;
            size: number;
            type: string;
            sha256: string;
        }): Promise<Upload> {
            return json<Upload>(
                await authed("/api/blob/uploads", jsonInit("POST", file)),
            );
        },

        // Open uploads, from any device, so one can be resumed.
        async listUploads(): Promise<Upload[]> {
            const body = await json<{ uploads: Upload[] }>(
                await authed("/api/blob/uploads"),
            );
            return body.uploads;
        },

        async listUploadParts(id: string): Promise<UploadedPart[]> {
            const body = await json<{ parts: UploadedPart[] }>(
                await authed(
                    `/api/blob/uploads/${encodeURIComponent(id)}/parts`,
                ),
            );
            return body.parts;
        },

        // At most 100 part numbers per call.
        async presignParts(
            id: string,
            partNumbers: number[],
        ): Promise<PartUrl[]> {
            const body = await json<{ parts: PartUrl[] }>(
                await authed(
                    `/api/blob/uploads/${encodeURIComponent(id)}/parts`,
                    jsonInit("POST", { partNumbers }),
                ),
            );
            return body.parts;
        },

        async completeUpload(id: string): Promise<StoredFile> {
            return json<StoredFile>(
                await authed(
                    `/api/blob/uploads/${encodeURIComponent(id)}/complete`,
                    { method: "POST" },
                ),
            );
        },

        async abortUpload(id: string): Promise<void> {
            const response = await authed(
                `/api/blob/uploads/${encodeURIComponent(id)}`,
                { method: "DELETE" },
            );
            if (!response.ok) throw await errorFrom(response);
        },

        async deleteFile(id: string): Promise<void> {
            const response = await authed(
                `/api/blob/files/${encodeURIComponent(id)}`,
                { method: "DELETE" },
            );
            if (!response.ok) throw await errorFrom(response);
        },

        // Permanently deletes the account and every file (GDPR erasure).
        // `code` is needed when MFA is on.
        async deleteAccount(password: string, code?: string): Promise<void> {
            await sendFresh(
                "/api/auth/me",
                jsonInit("DELETE", code ? { password, code } : { password }),
            );
            accessToken = null;
        },

        async getDownloadLink(id: string): Promise<DownloadLink> {
            return json<DownloadLink>(
                await authed(`/api/blob/download/${encodeURIComponent(id)}`),
            );
        },
    };
}

export type Api = ReturnType<typeof createApi>;

// One instance for the whole app, so every component shares the token and
// the in-flight refresh.
export const api = createApi({ baseUrl: "" });
