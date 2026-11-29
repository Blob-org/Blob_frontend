"use client";

import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { useAuth } from "@/app/providers";
import { ApiError } from "@/lib/api";
import { errorCode } from "@/lib/errors";
import { useErrorText } from "./useErrorText";

// The second login step for users with MFA on: a code from the authenticator
// app, or one of the recovery codes.
export function MfaCodeForm({
    mfaToken,
    onRestart,
}: {
    mfaToken: string;
    // Back to the password step, with a message to show there.
    onRestart(message: string | null): void;
}) {
    const t = useTranslations("mfaLogin");
    const errorText = useErrorText();
    const { completeMfa } = useAuth();
    const [recovery, setRecovery] = useState(false);
    const [code, setCode] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function onSubmit(event: FormEvent) {
        event.preventDefault();
        setBusy(true);
        setError(null);
        try {
            // On success the provider signs in and the page moves on.
            await completeMfa(mfaToken, code);
        } catch (caught) {
            setBusy(false);
            const code = errorCode(caught);
            if (caught instanceof ApiError && caught.restart) {
                onRestart(errorText("mfa_token_expired"));
            } else if (code === "invalid_code" || code === "unauthorized") {
                setError(
                    recovery ? t("wrongRecovery") : errorText("invalid_code"),
                );
                setCode("");
            } else {
                setError(errorText(code ?? "internal_error"));
            }
        }
    }

    return (
        <form className="card auth-card" onSubmit={onSubmit}>
            <h1>{t("title")}</h1>
            <p className="muted">
                {recovery ? t("recoveryHint") : t("totpHint")}
            </p>
            {recovery ? (
                <label key="recovery">
                    {t("recoveryLabel")}
                    <input
                        name="code"
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        placeholder="abcde-fghij"
                        required
                        value={code}
                        onChange={(event) => setCode(event.target.value)}
                    />
                </label>
            ) : (
                <label key="totp">
                    {t("codeLabel")}
                    <input
                        name="code"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9 ]{6,7}"
                        maxLength={7}
                        placeholder="123456"
                        required
                        // biome-ignore lint/a11y/noAutofocus: the only field on a step the user just arrived at
                        autoFocus
                        value={code}
                        onChange={(event) => setCode(event.target.value)}
                    />
                </label>
            )}
            {error && (
                <p className="error" role="alert">
                    {error}
                </p>
            )}
            <button type="submit" disabled={busy || code.trim() === ""}>
                {busy ? t("checking") : t("verify")}
            </button>
            <div className="auth-links">
                <button
                    type="button"
                    className="link"
                    onClick={() => {
                        setRecovery(!recovery);
                        setCode("");
                        setError(null);
                    }}
                >
                    {recovery ? t("useApp") : t("useRecovery")}
                </button>
                <button
                    type="button"
                    className="link"
                    onClick={() => onRestart(null)}
                >
                    {t("back")}
                </button>
            </div>
        </form>
    );
}
