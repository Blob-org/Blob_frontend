"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useState } from "react";
import { useAuth } from "@/app/providers";
import { api } from "@/lib/api";
import { type ErrorCode, errorCode } from "@/lib/errors";
import { useErrorText } from "./useErrorText";

// Where the link in the password reset email lands. Like /verify-email, the
// token is in the fragment (#token=…), so it never reaches a server log; it
// is kept in memory and removed from the address bar straight away.
export function ResetPassword() {
    const t = useTranslations("resetPassword");
    const errorText = useErrorText();
    const auth = useAuth();
    // Undefined until the fragment is read, null when there was none.
    const [token, setToken] = useState<string | null | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    const [done, setDone] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // A dead link needs a new email, not another password.
    const [linkDead, setLinkDead] = useState(false);

    useEffect(() => {
        const found = new URLSearchParams(window.location.hash.slice(1)).get(
            "token",
        );
        // React runs effects twice in development: keep the first read.
        setToken((current) => (current === undefined ? found : current));
        if (found) {
            window.history.replaceState(null, "", window.location.pathname);
        }
    }, []);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!token) return;
        const form = new FormData(event.currentTarget);
        const password = String(form.get("password"));
        if (password !== String(form.get("confirm"))) {
            setError(t("mismatch"));
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await api.resetPassword(token, password);
            // Every session was revoked; forget this tab's one too.
            if (auth.state.status === "signedIn") await auth.logout();
            setDone(true);
        } catch (caught) {
            const code: ErrorCode = errorCode(caught) ?? "internal_error";
            setLinkDead(code === "invalid_reset_link");
            setError(errorText(code));
        } finally {
            setBusy(false);
        }
    }

    if (token === undefined) return null;

    if (done || !token || linkDead) {
        return (
            <main className="auth-page">
                <div className="card auth-card">
                    <h1>{t("title")}</h1>
                    {done ? (
                        <p role="status">{t("done")}</p>
                    ) : (
                        <p className="error" role="alert">
                            {error ?? t("missingToken")}
                        </p>
                    )}
                    <p>
                        {done ? (
                            <Link href="/login">{t("signIn")}</Link>
                        ) : (
                            <Link href="/forgot-password">
                                {t("requestNew")}
                            </Link>
                        )}
                    </p>
                </div>
            </main>
        );
    }

    return (
        <main className="auth-page">
            <form className="card auth-card" onSubmit={onSubmit}>
                <h1>{t("title")}</h1>
                <label>
                    {t("newPassword")}
                    <input
                        name="password"
                        type="password"
                        autoComplete="new-password"
                        minLength={8}
                        maxLength={256}
                        required
                    />
                </label>
                <label>
                    {t("confirm")}
                    <input
                        name="confirm"
                        type="password"
                        autoComplete="new-password"
                        minLength={8}
                        maxLength={256}
                        required
                    />
                </label>
                {error && (
                    <p className="error" role="alert">
                        {error}
                    </p>
                )}
                <button type="submit" disabled={busy}>
                    {busy ? t("busy") : t("submit")}
                </button>
            </form>
        </main>
    );
}
