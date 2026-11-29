"use client";

import { useTranslations } from "next-intl";
import QRCode from "qrcode";
import { type FormEvent, useState } from "react";
import { useAuth } from "@/app/providers";
import { ApiError, api } from "@/lib/api";
import { errorCode } from "@/lib/errors";
import { useErrorText } from "./useErrorText";

type Phase =
    | { step: "idle" }
    // Scanning the QR code and confirming the first code.
    | { step: "setup"; secret: string; qr: string }
    // MFA is on; the recovery codes are shown this one time.
    | { step: "codes"; codes: string[] }
    | { step: "disable" };

// "JBSWY3DPEHPK3PXP" -> "JBSW Y3DP EHPK 3PXP", easier to type by hand.
const groupInFours = (secret: string) =>
    secret.match(/.{1,4}/g)?.join(" ") ?? secret;

// Turns two-factor authentication (TOTP) on and off.
export function MfaPanel() {
    const t = useTranslations("mfa");
    const tCommon = useTranslations("common");
    const errorText = useErrorText();
    const auth = useAuth();
    const [phase, setPhase] = useState<Phase>({ step: "idle" });
    const [code, setCode] = useState("");
    const [password, setPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);

    if (auth.state.status !== "signedIn") return null;
    const enabled = auth.state.user.mfaEnabled;

    function reset(next: Phase) {
        setPhase(next);
        setCode("");
        setPassword("");
        setError(null);
        setCopied(false);
    }

    function report(caught: unknown) {
        const code = errorCode(caught);
        if (caught instanceof ApiError && caught.status === 401) {
            if (!api.isSignedIn) {
                auth.sessionExpired();
                return;
            }
            // A wrong password or code; auth_service says which.
            setError(
                errorText(
                    code === "wrong_password"
                        ? "wrong_password"
                        : "invalid_code",
                ),
            );
            setCode("");
            return;
        }
        setError(code ? errorText(code) : t("failed"));
    }

    async function run(task: () => Promise<void>) {
        setBusy(true);
        setError(null);
        try {
            await task();
        } catch (caught) {
            report(caught);
        } finally {
            setBusy(false);
        }
    }

    const start = () =>
        run(async () => {
            const { secret, otpauthUrl } = await api.mfaSetup();
            const qr = await QRCode.toDataURL(otpauthUrl, {
                margin: 1,
                width: 200,
            });
            reset({ step: "setup", secret, qr });
        });

    const confirm = (event: FormEvent) => {
        event.preventDefault();
        return run(async () => {
            reset({ step: "codes", codes: await api.mfaEnable(code) });
        });
    };

    const turnOff = (event: FormEvent) => {
        event.preventDefault();
        return run(async () => {
            await api.mfaDisable(password, code);
            await auth.reloadUser();
            reset({ step: "idle" });
        });
    };

    // Only after the user has saved the codes: reloading the user switches
    // this panel to "on" and the codes are gone for good.
    const done = () =>
        run(async () => {
            await auth.reloadUser();
            reset({ step: "idle" });
        });

    function download(codes: string[]) {
        const text = [t("fileHeading"), t("fileHint"), "", ...codes, ""].join(
            "\n",
        );
        const url = URL.createObjectURL(
            new Blob([text], { type: "text/plain" }),
        );
        const link = document.createElement("a");
        link.href = url;
        link.download = "blob-storage-recovery-codes.txt";
        link.click();
        URL.revokeObjectURL(url);
    }

    async function copy(codes: string[]) {
        await navigator.clipboard.writeText(codes.join("\n"));
        setCopied(true);
    }

    const errorLine = error && (
        <p className="error" role="alert">
            {error}
        </p>
    );

    return (
        <section className="card mfa-panel">
            <h2>{t("title")}</h2>

            {phase.step === "idle" && (
                <>
                    <p className="muted">{enabled ? t("on") : t("off")}</p>
                    {errorLine}
                    {enabled ? (
                        <button
                            type="button"
                            className="secondary"
                            onClick={() => reset({ step: "disable" })}
                        >
                            {t("turnOffStart")}
                        </button>
                    ) : (
                        <button type="button" disabled={busy} onClick={start}>
                            {busy ? t("preparing") : t("turnOn")}
                        </button>
                    )}
                </>
            )}

            {phase.step === "setup" && (
                <form onSubmit={confirm}>
                    <ol className="steps">
                        <li>
                            {t("scan")}
                            <img
                                className="qr"
                                src={phase.qr}
                                alt={t("qrAlt")}
                                width={200}
                                height={200}
                            />
                            <span className="muted">{t("cantScan")}</span>
                            <code className="secret">
                                {groupInFours(phase.secret)}
                            </code>
                        </li>
                        <li>
                            <label>
                                {t("enterCode")}
                                <input
                                    inputMode="numeric"
                                    autoComplete="one-time-code"
                                    pattern="[0-9 ]{6,7}"
                                    maxLength={7}
                                    placeholder="123456"
                                    required
                                    value={code}
                                    onChange={(event) =>
                                        setCode(event.target.value)
                                    }
                                />
                            </label>
                        </li>
                    </ol>
                    {errorLine}
                    <div className="toolbar end">
                        <button
                            type="button"
                            className="secondary"
                            disabled={busy}
                            onClick={() => reset({ step: "idle" })}
                        >
                            {tCommon("cancel")}
                        </button>
                        <button type="submit" disabled={busy || code === ""}>
                            {busy ? t("checking") : t("turnOn")}
                        </button>
                    </div>
                </form>
            )}

            {phase.step === "codes" && (
                <>
                    <p>
                        <strong>{t("enabledTitle")}</strong> {t("saveCodes")}
                    </p>
                    <ul className="recovery-codes">
                        {phase.codes.map((recoveryCode) => (
                            <li key={recoveryCode}>
                                <code>{recoveryCode}</code>
                            </li>
                        ))}
                    </ul>
                    {errorLine}
                    <div className="toolbar end">
                        <button
                            type="button"
                            className="secondary"
                            onClick={() => download(phase.codes)}
                        >
                            {t("downloadTxt")}
                        </button>
                        <button
                            type="button"
                            className="secondary"
                            onClick={() => copy(phase.codes)}
                        >
                            {copied ? t("copied") : t("copy")}
                        </button>
                        <button type="button" disabled={busy} onClick={done}>
                            {t("saved")}
                        </button>
                    </div>
                </>
            )}

            {phase.step === "disable" && (
                <form onSubmit={turnOff}>
                    <p className="muted">{t("disableHint")}</p>
                    <label>
                        {tCommon("password")}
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
                    <label>
                        {tCommon("code")}
                        <input
                            autoComplete="one-time-code"
                            autoCapitalize="none"
                            spellCheck={false}
                            placeholder="123456"
                            required
                            value={code}
                            onChange={(event) => setCode(event.target.value)}
                        />
                    </label>
                    {errorLine}
                    <div className="toolbar end">
                        <button
                            type="button"
                            className="secondary"
                            disabled={busy}
                            onClick={() => reset({ step: "idle" })}
                        >
                            {tCommon("cancel")}
                        </button>
                        <button
                            type="submit"
                            className="danger"
                            disabled={busy || password === "" || code === ""}
                        >
                            {busy ? t("turningOff") : t("turnOff")}
                        </button>
                    </div>
                </form>
            )}
        </section>
    );
}
