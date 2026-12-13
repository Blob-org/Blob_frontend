"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { errorCode } from "@/lib/errors";
import { useErrorText } from "./useErrorText";

// Where the link in the verification email lands. The token is in the
// fragment (#token=…), so it never reaches a server log; it is sent to
// auth_service once, then removed from the address bar.
export function VerifyEmail() {
    const t = useTranslations("verifyEmail");
    const errorText = useErrorText();
    const [state, setState] = useState<"checking" | "done" | "failed">(
        "checking",
    );
    const [error, setError] = useState<string | null>(null);
    // React runs effects twice in development; a token works only once.
    const started = useRef(false);

    useEffect(() => {
        if (started.current) return;
        started.current = true;
        const token = new URLSearchParams(window.location.hash.slice(1)).get(
            "token",
        );
        window.history.replaceState(null, "", window.location.pathname);
        if (!token) {
            setError(errorText("invalid_verification_link"));
            setState("failed");
            return;
        }
        api.verifyEmail(token)
            .then(() => setState("done"))
            .catch((caught) => {
                setError(errorText(errorCode(caught) ?? "internal_error"));
                setState("failed");
            });
    }, [errorText]);

    return (
        <main className="auth-page">
            <div className="card auth-card">
                <h1>{t("title")}</h1>
                {state === "checking" && <p role="status">{t("checking")}</p>}
                {state === "done" && <p role="status">{t("done")}</p>}
                {state === "failed" && (
                    <>
                        <p className="error" role="alert">
                            {error}
                        </p>
                        <p className="muted">{t("failedHint")}</p>
                    </>
                )}
                {state !== "checking" && (
                    <p>
                        <Link href="/login">{t("signIn")}</Link>
                    </p>
                )}
            </div>
        </main>
    );
}
