"use client";

import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { useAuth } from "@/app/providers";
import { ApiError, api } from "@/lib/api";
import { errorCode } from "@/lib/errors";
import { useErrorText } from "./useErrorText";

// Lets the user erase their account and every file (GDPR right to erasure).
// Asks for the password again, and a code when MFA is on; auth_service
// checks both.
export function AccountPanel() {
    const t = useTranslations("account");
    const tCommon = useTranslations("common");
    const errorText = useErrorText();
    const { deleteAccount, sessionExpired, state } = useAuth();
    const mfaEnabled = state.status === "signedIn" && state.user.mfaEnabled;
    const [open, setOpen] = useState(false);
    const [password, setPassword] = useState("");
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function onSubmit(event: FormEvent) {
        event.preventDefault();
        setError(null);
        setBusy(true);
        try {
            // On success the provider signs out and the page leaves.
            await deleteAccount(password, mfaEnabled ? code : undefined);
        } catch (caught) {
            const code = errorCode(caught);
            if (caught instanceof ApiError && caught.status === 401) {
                if (!api.isSignedIn) {
                    sessionExpired();
                    return;
                }
                // A wrong password or code; auth_service says which.
                setError(
                    errorText(
                        code === "invalid_code"
                            ? "invalid_code"
                            : "wrong_password",
                    ),
                );
                setCode("");
            } else if (caught instanceof ApiError && caught.status === 502) {
                setError(errorText("erase_failed"));
            } else {
                setError(code ? errorText(code) : t("failed"));
            }
            setBusy(false);
        }
    }

    return (
        <section className="card danger-zone">
            <h2>{t("title")}</h2>
            <p className="muted">{t("warning")}</p>
            {!open ? (
                <button
                    type="button"
                    className="secondary danger"
                    onClick={() => setOpen(true)}
                >
                    {t("start")}
                </button>
            ) : (
                <form onSubmit={onSubmit}>
                    <label>
                        {t("confirmPassword")}
                        <input
                            type="password"
                            autoComplete="current-password"
                            required
                            value={password}
                            onChange={(event) =>
                                setPassword(event.target.value)
                            }
                        />
                    </label>
                    {mfaEnabled && (
                        <label>
                            {t("codeLabel")}
                            <input
                                autoComplete="one-time-code"
                                autoCapitalize="none"
                                spellCheck={false}
                                placeholder="123456"
                                required
                                value={code}
                                onChange={(event) =>
                                    setCode(event.target.value)
                                }
                            />
                        </label>
                    )}
                    {error && (
                        <p className="error" role="alert">
                            {error}
                        </p>
                    )}
                    <div className="toolbar">
                        <button
                            type="button"
                            className="secondary"
                            disabled={busy}
                            onClick={() => {
                                setOpen(false);
                                setPassword("");
                                setCode("");
                                setError(null);
                            }}
                        >
                            {tCommon("cancel")}
                        </button>
                        <button
                            type="submit"
                            className="danger"
                            disabled={
                                busy ||
                                password === "" ||
                                (mfaEnabled && code === "")
                            }
                        >
                            {busy ? t("deleting") : t("submit")}
                        </button>
                    </div>
                </form>
            )}
        </section>
    );
}
