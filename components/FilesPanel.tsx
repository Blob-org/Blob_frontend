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
import {
    formatBytes,
    formatDate,
    MAX_FILE_BYTES,
    MAX_UPLOAD_BYTES,
} from "@/lib/format";
import {
    type UploadProgress,
    UseFormUpload,
    uploadInParts,
} from "@/lib/upload";
import { useErrorText } from "./useErrorText";

type Run = {
    // Settles when the run has finished; `completed` is then set if it
    // stored the file.
    done?: Promise<void>;
    completed?: boolean;
    abort: AbortController;
    // Set by Cancel, so an upload the server starts just after is aborted.
    cancelled: boolean;
    uploadId: string | null;
};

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
    // A large file going straight to S3 in parts. Kept while paused, so
    // Resume can carry on with the same File.
    const [large, setLarge] = useState<{
        file: File;
        progress: UploadProgress | null;
        paused: boolean;
        sha256?: string;
        // Kept after a pause too, so Cancel can still abort it.
        uploadId?: string;
    } | null>(null);
    // The large upload running now, if any.
    const current = useRef<Run | null>(null);

    // Stops sending parts when the panel goes away; the upload stays open
    // on the server for a later resume.
    useEffect(() => () => current.current?.abort.abort(), []);
    // The server's form-upload cutoff, once it has told us.
    const cutoff = useRef(MAX_UPLOAD_BYTES);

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
        void load(); // reports its own errors
    }, [load]);

    // `fellBack` is set when the other path sent the file here, so a hop
    // with a lower body limit can't bounce it between the two forever.
    async function uploadForm(file: File, fellBack = false) {
        setUploading(file.name);
        try {
            const stored = await api.uploadFile(file);
            setFiles((current) => [stored, ...(current ?? [])]);
        } catch (caught) {
            // The server's form limit is lower than ours: send it in parts.
            if (
                caught instanceof ApiError &&
                caught.status === 413 &&
                !fellBack
            ) {
                cutoff.current = Math.min(cutoff.current, file.size - 1);
                setUploading(null);
                await uploadLarge(file, undefined, true);
                return;
            }
            report(caught, t("uploadFailed"));
        } finally {
            setUploading(null);
        }
    }

    // Starts or resumes a large file's upload. Resuming finds the open
    // upload on the server, so it also works after a reload or on another
    // device when the same file is picked again.
    async function uploadLarge(file: File, sha256?: string, fellBack = false) {
        // A paused run may still be completing (that call can't be
        // stopped). Wait for it, so Resume never starts a second upload of
        // a file that just finished.
        const previous = current.current;
        // Hides Resume while waiting, so it can't be queued twice.
        setLarge((current) => current && { ...current, paused: false });
        if (previous) {
            await previous.done;
            if (previous.completed) return;
        }
        let finished = () => {};
        const abort = new AbortController();
        // This run's own state, so a late answer from a cancelled run can't
        // touch a newer one.
        const run: Run = {
            abort,
            cancelled: false,
            uploadId: null,
            done: new Promise((resolve) => {
                finished = resolve;
            }),
        };
        current.current = run;
        setLarge((previous) => ({
            file,
            progress: null,
            paused: false,
            sha256,
            uploadId: previous?.file === file ? previous.uploadId : undefined,
        }));
        // Updates from a run that was paused or replaced are dropped.
        const live = () => current.current === run;
        try {
            const stored = await uploadInParts({
                api,
                file,
                sha256,
                signal: abort.signal,
                onHashed: (hash) => {
                    if (!live()) return;
                    setLarge(
                        (current) => current && { ...current, sha256: hash },
                    );
                },
                onProgress: (progress) => {
                    if (!live()) return;
                    setLarge((current) => current && { ...current, progress });
                },
                onUpload: (upload) => {
                    if (run.cancelled) {
                        api.abortUpload(upload.id).catch(() => {});
                        return;
                    }
                    run.uploadId = upload.id;
                    // Even if paused meanwhile, so Cancel can abort it.
                    setLarge((current) =>
                        current?.file === file
                            ? { ...current, uploadId: upload.id }
                            : current,
                    );
                },
            });
            run.completed = true;
            // Even a paused run's late answer is a stored file; list it once.
            setFiles((current) => [
                stored,
                ...(current ?? []).filter((f) => f.id !== stored.id),
            ]);
            if (live()) setLarge(null);
        } catch (caught) {
            if (abort.signal.aborted) return;
            if (caught instanceof UseFormUpload) {
                setLarge(null);
                if (fellBack) {
                    setError(t("uploadFailed"));
                    return;
                }
                cutoff.current = caught.maxUploadBytes;
                await uploadForm(file, true);
                return;
            }
            // Kept, so Resume carries on from the parts that arrived, unless
            // the server refused in a way a retry can't change (too large,
            // invalid, size mismatch).
            const final =
                (caught instanceof ApiError &&
                    caught.status >= 400 &&
                    caught.status < 500 &&
                    ![401, 408, 409, 429].includes(caught.status)) ||
                // Waiting won't free a slot; an open upload must end.
                (caught instanceof ApiError &&
                    caught.code === "too_many_uploads");
            setLarge((current) =>
                final ? null : current && { ...current, paused: true },
            );
            // Only API answers and failed fetches (TypeError) say something
            // about the gateway; an S3 or file-read failure doesn't.
            if (caught instanceof ApiError || caught instanceof TypeError) {
                report(caught, t("uploadFailed"));
            } else {
                setError(t("uploadFailed"));
            }
        } finally {
            finished();
            // A paused run stays current until Resume replaces it, so
            // Resume can wait for it; others are cleared.
            if (current.current === run && !abort.signal.aborted) {
                current.current = null;
            }
        }
    }

    function onPause() {
        current.current?.abort.abort();
        setLarge((current) => current && { ...current, paused: true });
    }

    async function onCancel() {
        const run = current.current;
        const id = run?.uploadId ?? large?.uploadId;
        setLarge(null);
        current.current = null;
        if (run) {
            run.cancelled = true;
            run.abort.abort();
        }
        if (!id) return;
        try {
            await api.abortUpload(id);
        } catch (caught) {
            // Completed just before (409), or already gone (404, 410).
            if (
                caught instanceof ApiError &&
                [404, 409, 410].includes(caught.status)
            ) {
                return;
            }
            report(caught, t("uploadFailed"));
        }
    }

    async function onPick(event: ChangeEvent<HTMLInputElement>) {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        setError(null);
        if (file.size > MAX_FILE_BYTES) {
            setError(errorText("file_too_large"));
            return;
        }
        if (file.size <= cutoff.current) {
            await uploadForm(file);
        } else {
            await uploadLarge(file);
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

    function largeStatus(state: NonNullable<typeof large>) {
        const { file, progress, paused } = state;
        const percent = progress
            ? Math.floor((progress.done / Math.max(progress.total, 1)) * 100)
            : 0;
        if (paused) return t("paused", { name: file.name, percent });
        if (!progress || progress.phase === "hashing") {
            return t("hashing", { name: file.name, percent });
        }
        return t("uploadingPercent", { name: file.name, percent });
    }

    return (
        <section className="card">
            <div className="toolbar">
                <p className="muted">
                    {t("limit", {
                        size: formatBytes(MAX_FILE_BYTES, locale),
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
                    disabled={uploading !== null || large !== null}
                    onClick={() => input.current?.click()}
                >
                    {uploading
                        ? t("uploading", { name: uploading })
                        : t("upload")}
                </button>
            </div>

            {large && (
                <div className="upload-progress">
                    <p className="muted" aria-live="polite">
                        {largeStatus(large)}
                    </p>
                    <progress
                        max={large.file.size}
                        value={large.progress?.done ?? 0}
                    />
                    <div className="toolbar end">
                        {large.paused ? (
                            <button
                                type="button"
                                className="secondary"
                                onClick={() => {
                                    setError(null);
                                    void uploadLarge(large.file, large.sha256);
                                }}
                            >
                                {t("resume")}
                            </button>
                        ) : (
                            <button
                                type="button"
                                className="secondary"
                                onClick={onPause}
                            >
                                {t("pause")}
                            </button>
                        )}
                        <button
                            type="button"
                            className="secondary danger"
                            onClick={onCancel}
                        >
                            {t("cancel")}
                        </button>
                    </div>
                </div>
            )}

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
