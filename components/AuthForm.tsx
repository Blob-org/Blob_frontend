"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useState } from "react";
import { useAuth } from "@/app/providers";
import { errorCode } from "@/lib/errors";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { MfaCodeForm } from "./MfaCodeForm";
import { useErrorText } from "./useErrorText";

const SWITCH_HREF = { login: "/register", register: "/login" } as const;

export function AuthForm({ mode }: { mode: "login" | "register" }) {
    const t = useTranslations("auth");
    const errorText = useErrorText();
    const auth = useAuth();
    const router = useRouter();
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    // Set when the password was right and MFA needs a code next.
    const [mfaToken, setMfaToken] = useState<string | null>(null);

    useEffect(() => {
        if (auth.state.status === "signedIn") router.replace("/");
    }, [auth.state.status, router]);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const email = String(form.get("email"));
        const password = String(form.get("password"));
        setBusy(true);
        setError(null);
        try {
            if (mode === "login") {
                const { mfaToken } = await auth.login(email, password);
                if (mfaToken) setMfaToken(mfaToken);
            } else {
                await auth.register(email, password);
            }
        } catch (caught) {
            setError(errorText(errorCode(caught) ?? "internal_error"));
        } finally {
            setBusy(false);
        }
    }

    if (mfaToken) {
        return (
            <main className="auth-page">
                <MfaCodeForm
                    mfaToken={mfaToken}
                    onRestart={(message) => {
                        setMfaToken(null);
                        setError(message);
                    }}
                />
            </main>
        );
    }

    return (
        <main className="auth-page">
            <form className="card auth-card" onSubmit={onSubmit}>
                <h1>{t(`${mode}.title`)}</h1>
                <label>
                    {t("email")}
                    <input
                        name="email"
                        type="email"
                        autoComplete="email"
                        required
                    />
                </label>
                <label>
                    {t("password")}
                    <input
                        name="password"
                        type="password"
                        autoComplete={
                            mode === "login"
                                ? "current-password"
                                : "new-password"
                        }
                        minLength={mode === "register" ? 8 : undefined}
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
                    {busy ? t(`${mode}.busy`) : t(`${mode}.submit`)}
                </button>
                <p className="muted">
                    {t(`${mode}.switchText`)}{" "}
                    <Link href={SWITCH_HREF[mode]}>
                        {t(`${mode}.switchLink`)}
                    </Link>
                </p>
                <LanguageSwitcher />
            </form>
        </main>
    );
}
