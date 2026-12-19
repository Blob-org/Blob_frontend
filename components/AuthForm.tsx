"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useState } from "react";
import { useAuth } from "@/app/providers";
import { api } from "@/lib/api";
import { type ErrorCode, errorCode } from "@/lib/errors";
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
    // The address a confirmation link was sent to, after signing up.
    const [sentTo, setSentTo] = useState<{
        email: string;
        emailSent: boolean;
    } | null>(null);
    // The address of a sign-in refused because it isn't confirmed yet.
    const [unverified, setUnverified] = useState<string | null>(null);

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
        setUnverified(null);
        try {
            if (mode === "login") {
                const { mfaToken } = await auth.login(email, password);
                if (mfaToken) setMfaToken(mfaToken);
            } else {
                const { emailSent } = await auth.register(email, password);
                setSentTo({ email, emailSent });
            }
        } catch (caught) {
            const code: ErrorCode = errorCode(caught) ?? "internal_error";
            if (code === "email_not_verified") setUnverified(email);
            setError(errorText(code));
        } finally {
            setBusy(false);
        }
    }

    if (sentTo) {
        return (
            <main className="auth-page">
                <div className="card auth-card">
                    <h1>{t("checkEmail.title")}</h1>
                    <p>
                        {sentTo.emailSent
                            ? t("checkEmail.body", { email: sentTo.email })
                            : t("checkEmail.notSent", { email: sentTo.email })}
                    </p>
                    <ResendButton email={sentTo.email} />
                    <p className="muted">
                        <Link href="/login">{t("checkEmail.signIn")}</Link>
                    </p>
                </div>
            </main>
        );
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
                {unverified && (
                    <ResendButton key={unverified} email={unverified} />
                )}
                {mode === "login" && (
                    <p className="muted">
                        <Link href="/forgot-password">{t("login.forgot")}</Link>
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

// Asks auth_service for a new confirmation link. The answer is the same
// whether or not the address has an account, so this just says it's sent.
function ResendButton({ email }: { email: string }) {
    const t = useTranslations("auth.checkEmail");
    const errorText = useErrorText();
    const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
    const [error, setError] = useState<string | null>(null);

    async function resend() {
        setState("busy");
        setError(null);
        try {
            await api.resendVerification(email);
            setState("sent");
        } catch (caught) {
            setError(errorText(errorCode(caught) ?? "internal_error"));
            setState("idle");
        }
    }

    return (
        <>
            {state === "sent" ? (
                <p role="status">{t("resent")}</p>
            ) : (
                <button
                    type="button"
                    className="secondary"
                    onClick={resend}
                    disabled={state === "busy"}
                >
                    {state === "busy" ? t("resending") : t("resend")}
                </button>
            )}
            {error && (
                <p className="error" role="alert">
                    {error}
                </p>
            )}
        </>
    );
}
