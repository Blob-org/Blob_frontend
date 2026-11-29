"use client";

import { useLocale, useTranslations } from "next-intl";
import {
    type ChangeEvent,
    useCallback,
    useEffect,
    useRef,
    useState,
} from "react";
import { useAuth } from "@/app/providers";
import { ApiError, api, type StoredFile } from "@/lib/api";
import { errorCode } from "@/lib/errors";
import { formatBytes, formatDate, MAX_UPLOAD_BYTES } from "@/lib/format";
import { useErrorText } from "./useErrorText";

export function FilesPanel() {
    const t = useTranslations("files");
    const locale = useLocale();
    const errorText = useErrorText();
    const { sessionExpired } = useAuth();
    const [files, setFiles] = useState<StoredFile[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [uploading, setUploading] = useState<string | null>(null);
    const [downloading, setDownloading] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<string | null>(null);
    const input = useRef<HTMLInputElement>(null);

    // Every request goes through here, so an expired session sends the user
    // back to sign in from anywhere on the page.
    const report = useCallback(
        (caught: unknown, fallback: string) => {
            if (caught instanceof ApiError && caught.status === 401) {
                sessionExpired();
                return;
            }
            // Every 502 here comes from storage, whichever hop answered.
            const code =
                caught instanceof ApiError && caught.status === 502
                    ? "storage_unavailable"
                    : errorCode(caught);
            setError(code ? errorText(code) : fallback);
        },
        [sessionExpired, errorText],
    );

    const load = useCallback(async () => {
        try {
            setFiles(await api.listFiles());
        } catch (caught) {
            report(caught, t("loadFailed"));
        }
    }, [report, t]);

    useEffect(() => {
        load();
    }, [load]);

    async function onPick(event: ChangeEvent<HTMLInputElement>) {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        setError(null);
        if (file.size > MAX_UPLOAD_BYTES) {
            setError(errorText("file_too_large"));
            return;
        }
        setUploading(file.name);
        try {
            const stored = await api.uploadFile(file);
            setFiles((current) => [stored, ...(current ?? [])]);
        } catch (caught) {
            report(caught, t("uploadFailed"));
        } finally {
            setUploading(null);
        }
    }

    async function onDownload(file: StoredFile) {
        setError(null);
        setDownloading(file.id);
        try {
            const link = await api.getDownloadLink(file.id);
            // The presigned link answers with Content-Disposition: attachment,
            // so the browser saves the file and stays on this page.
            window.location.href = link.url;
        } catch (caught) {
            report(caught, t("downloadFailed"));
        } finally {
            setDownloading(null);
        }
    }

    async function onDelete(file: StoredFile) {
        if (!window.confirm(t("confirmDelete", { name: file.name }))) return;
        setError(null);
        setDeleting(file.id);
        try {
            await api.deleteFile(file.id);
            setFiles((current) =>
                (current ?? []).filter((f) => f.id !== file.id),
            );
        } catch (caught) {
            report(caught, t("deleteFailed"));
        } finally {
            setDeleting(null);
        }
    }

    return (
        <section className="card">
            <div className="toolbar">
                <p className="muted">
                    {t("limit", {
                        size: formatBytes(MAX_UPLOAD_BYTES, locale),
                    })}
                </p>
                <input
                    ref={input}
                    type="file"
                    hidden
                    onChange={onPick}
                    aria-label={t("pickLabel")}
                />
                <button
                    type="button"
                    disabled={uploading !== null}
                    onClick={() => input.current?.click()}
                >
                    {uploading
                        ? t("uploading", { name: uploading })
                        : t("upload")}
                </button>
            </div>

            {error && (
                <p className="error" role="alert">
                    {error}
                </p>
            )}

            {files === null ? (
                <p className="muted">{t("loading")}</p>
            ) : files.length === 0 ? (
                <p className="empty">{t("empty")}</p>
            ) : (
                <table className="files">
                    <thead>
                        <tr>
                            <th>{t("name")}</th>
                            <th className="num">{t("size")}</th>
                            <th>{t("type")}</th>
                            <th>{t("uploaded")}</th>
                            <th aria-label={t("actions")} />
                        </tr>
                    </thead>
                    <tbody>
                        {files.map((file) => (
                            <tr key={file.id}>
                                <td className="name" title={file.name}>
                                    {file.name}
                                </td>
                                <td className="num">
                                    {formatBytes(file.size, locale)}
                                </td>
                                <td className="muted">{file.type}</td>
                                <td className="muted">
                                    {formatDate(file.createdAt, locale)}
                                </td>
                                <td className="actions">
                                    <button
                                        type="button"
                                        className="secondary"
                                        disabled={downloading === file.id}
                                        onClick={() => onDownload(file)}
                                    >
                                        {downloading === file.id
                                            ? t("preparing")
                                            : t("download")}
                                    </button>
                                    <button
                                        type="button"
                                        className="secondary danger"
                                        disabled={deleting === file.id}
                                        onClick={() => onDelete(file)}
                                    >
                                        {deleting === file.id
                                            ? t("deleting")
                                            : t("delete")}
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </section>
    );
}
