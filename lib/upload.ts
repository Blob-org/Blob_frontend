import { createSHA256 } from "hash-wasm";
import type { Api, StoredFile, Upload } from "./api";
import { ApiError } from "./api";

// Large files go straight from the browser to S3 in parts (blob_storage ADR
// 0012): blob_storage starts the upload and signs a URL per part, the
// browser PUTs the parts to S3 itself, then asks blob_storage to complete.
// No file byte passes through this app's server or the gateway.

export type UploadProgress =
    | { phase: "hashing"; done: number; total: number }
    | { phase: "uploading"; done: number; total: number };

// Sends one part and resolves with the ETag S3 answers with. `onProgress`
// gets the bytes of this part sent so far.
export type PutPart = (
    url: string,
    data: Blob,
    onProgress: (sent: number) => void,
    signal: AbortSignal,
) => Promise<string>;

// Thrown when blob_storage says the file is small enough for the form
// upload; `maxUploadBytes` is its real cutoff.
export class UseFormUpload extends Error {
    constructor(readonly maxUploadBytes: number) {
        super("Use the form upload for this file");
        this.name = "UseFormUpload";
    }
}

const HASH_CHUNK = 16 * 1024 * 1024;
// Signed just before use: 16 parts of 16 MiB go well within a URL's 15
// minutes on most connections, where 100 would not.
const PRESIGN_BATCH = 16;
const PARALLEL_PARTS = 4;
const PART_RETRIES = 3;

// SHA-256 of the file, read 16 MiB at a time so a 5 GiB file never sits in
// memory. Web Crypto can only hash a whole buffer, hence the WASM hasher.
export async function hashFile(
    file: Blob,
    onProgress: (done: number) => void = () => {},
    signal?: AbortSignal,
): Promise<string> {
    const hasher = await createSHA256();
    hasher.init();
    for (let offset = 0; offset < file.size; offset += HASH_CHUNK) {
        signal?.throwIfAborted();
        const chunk = file.slice(offset, offset + HASH_CHUNK);
        hasher.update(new Uint8Array(await chunk.arrayBuffer()));
        onProgress(Math.min(offset + HASH_CHUNK, file.size));
    }
    return hasher.digest("hex");
}

// XMLHttpRequest, because fetch can't report upload progress.
export const xhrPutPart: PutPart = (url, data, onProgress, signal) =>
    new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("PUT", url);
        xhr.upload.onprogress = (event) => onProgress(event.loaded);
        xhr.onload = () => {
            const etag = xhr.getResponseHeader("ETag");
            if (xhr.status >= 200 && xhr.status < 300 && etag) {
                resolve(etag);
            } else {
                // No ETag on a 200 means the bucket's CORS rule doesn't
                // expose it.
                reject(new PartError(xhr.status));
            }
        };
        xhr.onerror = () => reject(new PartError(0));
        // A stalled connection fails the part, so the retry takes over
        // instead of the upload hanging. Generous for one 16 MiB part.
        xhr.timeout = 10 * 60 * 1000;
        xhr.ontimeout = () => reject(new PartError(0));
        const abort = () => xhr.abort();
        signal.addEventListener("abort", abort, { once: true });
        xhr.onloadend = () => signal.removeEventListener("abort", abort);
        xhr.onabort = () => reject(signal.reason);
        xhr.send(data);
    });

export class PartError extends Error {
    constructor(readonly status: number) {
        super(`Part upload failed (${status})`);
        this.name = "PartError";
    }
}

const sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal.addEventListener("abort", onAbort, { once: true });
    });

// Finds an open upload of this same file, from this or another device.
async function findResumable(api: Api, file: File, sha256: string) {
    const open = await api.listUploads();
    return open.find(
        (u) =>
            u.name === file.name && u.size === file.size && u.sha256 === sha256,
    );
}

// Uploads `file` in parts and returns the stored file. Resumes an open
// upload of the same file (same name, size and SHA-256) if there is one, so
// a reload, a dropped connection or another device carries on where it
// stopped. Aborting `signal` stops sending but keeps the upload open for a
// later resume; call api.abortUpload to give it up.
export async function uploadInParts({
    api,
    file,
    signal: outerSignal = new AbortController().signal,
    onProgress = () => {},
    onUpload = () => {},
    putPart = xhrPutPart,
    retryDelayMs = (attempt: number) => 1000 * 2 ** attempt,
    sha256: knownSha256,
    onHashed = () => {},
}: {
    api: Api;
    file: File;
    signal?: AbortSignal;
    onProgress?: (progress: UploadProgress) => void;
    // Called once the upload exists, with its id (for Cancel).
    onUpload?: (upload: Upload) => void;
    putPart?: PutPart;
    retryDelayMs?: (attempt: number) => number;
    // From an earlier try, so Resume doesn't hash the file again.
    sha256?: string;
    onHashed?: (sha256: string) => void;
}): Promise<StoredFile> {
    // Aborted by the caller, or when one part fails for good, so the other
    // workers stop sending instead of running on in the background.
    const stop = new AbortController();
    const onOuterAbort = () => stop.abort(outerSignal.reason);
    if (outerSignal.aborted) onOuterAbort();
    outerSignal.addEventListener("abort", onOuterAbort, { once: true });
    const signal = stop.signal;
    try {
        return await run();
    } catch (caught) {
        stop.abort(caught);
        throw caught;
    } finally {
        outerSignal.removeEventListener("abort", onOuterAbort);
    }

    async function run(): Promise<StoredFile> {
        const total = file.size;
        const sha256 =
            knownSha256 ??
            (await hashFile(
                file,
                (done) => onProgress({ phase: "hashing", done, total }),
                signal,
            ));
        onHashed(sha256);

        let upload = await findResumable(api, file, sha256);
        const resumed = upload !== undefined;
        if (!upload) {
            try {
                upload = await api.startUpload({
                    name: file.name,
                    size: file.size,
                    type: file.type,
                    sha256,
                });
            } catch (caught) {
                if (caught instanceof ApiError) {
                    const max = caught.details.maxUploadBytes;
                    if (typeof max === "number") throw new UseFormUpload(max);
                }
                throw caught;
            }
        }
        onUpload(upload);
        const { id, partSize, partCount } = upload;

        const received = resumed ? await api.listUploadParts(id) : [];
        const have = new Set(received.map((p) => p.partNumber));
        const sent = new Map<number, number>(
            received.map((p) => [p.partNumber, p.size]),
        );
        const report = () => {
            let done = 0;
            for (const bytes of sent.values()) done += bytes;
            onProgress({ phase: "uploading", done, total });
        };
        report();

        const missing: number[] = [];
        for (let n = 1; n <= partCount; n++) if (!have.has(n)) missing.push(n);

        for (let i = 0; i < missing.length; i += PRESIGN_BATCH) {
            signal.throwIfAborted();
            const batch = missing.slice(i, i + PRESIGN_BATCH);
            let urls = new Map(
                (await api.presignParts(id, batch)).map((p) => [
                    p.partNumber,
                    p,
                ]),
            );

            // Sends one part, retrying with backoff. A 403 usually means the
            // URL expired, so it is signed again first.
            const send = async (partNumber: number) => {
                const start = (partNumber - 1) * partSize;
                const data = file.slice(start, start + partSize);
                for (let attempt = 0; ; attempt++) {
                    signal.throwIfAborted();
                    const part = urls.get(partNumber);
                    if (!part) throw new Error(`No URL for part ${partNumber}`);
                    try {
                        await putPart(
                            part.url,
                            data,
                            (bytes) => {
                                sent.set(partNumber, bytes);
                                report();
                            },
                            signal,
                        );
                        sent.set(partNumber, data.size);
                        report();
                        return;
                    } catch (caught) {
                        if (signal.aborted) throw signal.reason;
                        sent.delete(partNumber);
                        report();
                        if (attempt >= PART_RETRIES) throw caught;
                        await sleep(retryDelayMs(attempt), signal);
                        if (
                            caught instanceof PartError &&
                            caught.status === 403
                        ) {
                            const [fresh] = await api.presignParts(id, [
                                partNumber,
                            ]);
                            if (fresh)
                                urls = new Map(urls).set(partNumber, fresh);
                        }
                    }
                }
            };

            // PARALLEL_PARTS at a time.
            const queue = [...batch];
            await Promise.all(
                Array.from(
                    { length: Math.min(PARALLEL_PARTS, queue.length) },
                    async () => {
                        for (
                            let next = queue.shift();
                            next !== undefined;
                            next = queue.shift()
                        ) {
                            try {
                                await send(next);
                            } catch (caught) {
                                stop.abort(caught);
                                throw caught;
                            }
                        }
                    },
                ),
            );
        }

        // Retried, because a lost answer would otherwise leave a finished
        // upload that a later Resume can't find; the server answers a repeat
        // with the same record.
        for (let attempt = 0; ; attempt++) {
            signal.throwIfAborted();
            try {
                return await api.completeUpload(id);
            } catch (caught) {
                const status = caught instanceof ApiError ? caught.status : 0;
                const retryable = status === 0 || status >= 500;
                if (!retryable || attempt >= PART_RETRIES) throw caught;
                await sleep(retryDelayMs(attempt), signal);
            }
        }
    }
}
