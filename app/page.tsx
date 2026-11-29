"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { AccountPanel } from "@/components/AccountPanel";
import { FilesPanel } from "@/components/FilesPanel";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { MfaPanel } from "@/components/MfaPanel";
import { useAuth } from "./providers";

export default function Home() {
    const t = useTranslations("home");
    const tCommon = useTranslations("common");
    const auth = useAuth();
    const router = useRouter();

    useEffect(() => {
        if (auth.state.status === "signedOut") router.replace("/login");
    }, [auth.state.status, router]);

    if (auth.state.status !== "signedIn") {
        return <p className="loading">{tCommon("loading")}</p>;
    }

    return (
        <main className="page">
            <header className="topbar">
                <h1>{t("title")}</h1>
                <div className="account">
                    <LanguageSwitcher />
                    <span className="muted">{auth.state.user.email}</span>
                    <button
                        type="button"
                        className="secondary"
                        onClick={() => auth.logout()}
                    >
                        {t("signOut")}
                    </button>
                </div>
            </header>
            <FilesPanel />
            <MfaPanel />
            <AccountPanel />
        </main>
    );
}
