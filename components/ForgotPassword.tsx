"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { type FormEvent, useState } from "react";
import { api } from "@/lib/api";
import { errorCode } from "@/lib/errors";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { useErrorText } from "./useErrorText";

// Asks auth_service to email a reset link. The answer is the same whether
// or not the address has an account, so the page only says "if".
export function ForgotPassword() {
    const t = useTranslations("forgotPassword");
    const tAuth = useTranslations("auth");
    const errorText = useErrorText();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [sentTo, setSentTo] = useState<string | null>(null);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const email = String(new FormData(event.currentTarget).get("email"));
        setBusy(true);
        setError(null);
        try {
            await api.forgotPassword(email);
            setSentTo(email);
        } catch (caught) {
            setError(errorText(errorCode(caught) ?? "internal_error"));
        } finally {
            setBusy(false);
        }
    }

    if (sentTo) {
        return (
            <main className="auth-page">
                <div className="card auth-card">
                    <h1>{t("title")}</h1>
                    <p role="status">{t("sent", { email: sentTo })}</p>
                    <p className="muted">
                        <Link href="/login">{t("signIn")}</Link>
                    </p>
                </div>
            </main>
        );
    }

    return (
        <main className="auth-page">
            <form className="card auth-card" onSubmit={onSubmit}>
                <h1>{t("title")}</h1>
                <p className="muted">{t("intro")}</p>
                <label>
                    {tAuth("email")}
                    <input
                        name="email"
                        type="email"
                        autoComplete="email"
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
                <p className="muted">
                    <Link href="/login">{t("signIn")}</Link>
                </p>
                <LanguageSwitcher />
            </form>
        </main>
    );
}
