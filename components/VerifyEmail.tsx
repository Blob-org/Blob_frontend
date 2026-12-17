"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { errorCode } from "@/lib/errors";
import { useErrorText } from "./useErrorText";

// Where the link in the verification email lands. The token is in the
// fragment (#token=…), so it never reaches a server log; it is taken out of
// the address bar straight away and kept in memory only.
//
// Confirming asks for the password chosen at sign-up: the link alone isn't
// enough, so someone who owns an address can't be tricked into confirming a
// sign-up another person made with it.
export function VerifyEmail() {
    const t = useTranslations("verifyEmail");
    const tAuth = useTranslations("auth");
    const errorText = useErrorText();
    const [token, setToken] = useState<string | null>(null);
    const [state, setState] = useState<
        "loading" | "ready" | "busy" | "done" | "failed"
    >("loading");
    const [error, setError] = useState<string | null>(null);
    // React runs effects twice in development; read the fragment only once,
    // before it is removed.
    const started = useRef(false);

    useEffect(() => {
        if (started.current) return;
        started.current = true;
        const fromLink = new URLSearchParams(window.location.hash.slice(1)).get(
            "token",
        );
        window.history.replaceState(null, "", window.location.pathname);
        if (!fromLink) {
            setError(errorText("invalid_verification_link"));
            setState("failed");
            return;
        }
        setToken(fromLink);
        setState("ready");
    }, [errorText]);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!token) return;
        const password = String(
            new FormData(event.currentTarget).get("password"),
        );
        setState("busy");
        setError(null);
        try {
            await api.verifyEmail(token, password);
            setToken(null);
            setState("done");
        } catch (caught) {
            const code = errorCode(caught) ?? "internal_error";
            setError(errorText(code));
            // Only a dead link ends here; after anything else (a wrong
            // password, a network error, auth restarting) the link still
            // works, so the user can try again.
            if (code === "invalid_verification_link") {
                setToken(null);
                setState("failed");
            } else {
                setState("ready");
            }
        }
    }

    const askPassword = state === "ready" || state === "busy";

    return (
        <main className="auth-page">
            {askPassword ? (
                <form className="card auth-card" onSubmit={onSubmit}>
                    <h1>{t("title")}</h1>
                    <p>{t("askPassword")}</p>
                    <label>
                        {tAuth("password")}
                        <input
                            name="password"
                            type="password"
                            autoComplete="current-password"
                            maxLength={256}
                            required
                        />
                    </label>
                    {error && (
                        <p className="error" role="alert">
                            {error}
                        </p>
                    )}
                    <p className="muted">{t("notYou")}</p>
                    <button type="submit" disabled={state === "busy"}>
                        {state === "busy" ? t("checking") : t("submit")}
                    </button>
                </form>
            ) : (
                <div className="card auth-card">
                    <h1>{t("title")}</h1>
                    {state === "done" && <p role="status">{t("done")}</p>}
                    {state === "failed" && (
                        <>
                            <p className="error" role="alert">
                                {error}
                            </p>
                            <p className="muted">{t("failedHint")}</p>
                        </>
                    )}
                    {state !== "loading" && (
                        <p>
                            <Link href="/login">{t("signIn")}</Link>
                        </p>
                    )}
                </div>
            )}
        </main>
    );
}
