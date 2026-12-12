import { expect, test } from "bun:test";
import { type Api, ApiError, type StoredFile, type Upload } from "./api";
import {
    hashFile,
    PartError,
    type PutPart,
    UseFormUpload,
    uploadInParts,
} from "./upload";

const sha256 = (data: Uint8Array) =>
    new Bun.CryptoHasher("sha256").update(data).digest("hex");

const bytes = (n: number) => new Uint8Array(n).map((_, i) => i % 251);

// A fake blob_storage plus S3: parts land in `stored`, keyed by number.
function fakeServer(options: { open?: Upload[]; received?: number[] } = {}) {
    const stored = new Map<number, Uint8Array>();
    const calls: string[] = [];
    let upload: Upload | null = null;
    const api = {
        async listUploads() {
            calls.push("list");
            return options.open ?? [];
        },
        async startUpload(file: {
            name: string;
            size: number;
            type: string;
            sha256: string;
        }) {
            calls.push("start");
            upload = {
                id: "up-1",
                fileId: "f-1",
                ...file,
                partSize: 4,
                partCount: Math.ceil(file.size / 4),
                createdAt: "",
                expiresAt: "",
            };
            return upload;
        },
        async listUploadParts() {
            calls.push("parts");
            return (options.received ?? []).map((partNumber) => ({
                partNumber,
                etag: `"e${partNumber}"`,
                size: 4,
            }));
        },
        async presignParts(_id: string, numbers: number[]) {
            calls.push(`presign ${numbers.join(",")}`);
            return numbers.map((partNumber) => ({
                partNumber,
                size: 4,
                url: `s3://part/${partNumber}`,
            }));
        },
        async completeUpload(id: string) {
            calls.push(`complete ${id}`);
            return { id: "f-1" } as StoredFile;
        },
    } as unknown as Api;
    const putPart: PutPart = async (url, data, onProgress) => {
        const n = Number(url.split("/").pop());
        stored.set(n, new Uint8Array(await data.arrayBuffer()));
        onProgress(data.size);
        return `"e${n}"`;
    };
    return {
        api,
        stored,
        calls,
        putPart,
        get upload() {
            return upload;
        },
    };
}

test("hashFile hashes in chunks to the same digest", async () => {
    const data = bytes(40 * 1024 * 1024 + 3);
    expect(await hashFile(new Blob([data]))).toBe(sha256(data));
});

test("uploads every part, then completes", async () => {
    const server = fakeServer();
    const data = bytes(10);
    const progress: number[] = [];
    const stored = await uploadInParts({
        api: server.api,
        file: new File([data], "big.bin"),
        putPart: server.putPart,
        onProgress: (p) => {
            if (p.phase === "uploading") progress.push(p.done);
        },
    });
    expect(stored.id).toBe("f-1");
    expect(server.upload?.sha256).toBe(sha256(data));
    expect([...server.stored.keys()].sort()).toEqual([1, 2, 3]);
    expect(server.stored.get(3)).toEqual(data.slice(8));
    expect(progress.at(-1)).toBe(10);
    expect(server.calls).toEqual([
        "list",
        "start",
        "presign 1,2,3",
        "complete up-1",
    ]);
});

test("resumes an open upload of the same file and sends only missing parts", async () => {
    const data = bytes(12);
    const open: Upload = {
        id: "up-9",
        fileId: "f-9",
        name: "big.bin",
        size: 12,
        type: "",
        sha256: sha256(data),
        partSize: 4,
        partCount: 3,
        createdAt: "",
        expiresAt: "",
    };
    const server = fakeServer({ open: [open], received: [1, 3] });
    await uploadInParts({
        api: server.api,
        file: new File([data], "big.bin"),
        putPart: server.putPart,
    });
    expect(server.calls).toEqual([
        "list",
        "parts",
        "presign 2",
        "complete up-9",
    ]);
});

test("a failed part is retried, and a stale cutoff falls back to the form", async () => {
    const server = fakeServer();
    let failures = 1;
    const flaky: PutPart = async (...args) => {
        if (failures-- > 0) throw new Error("network");
        return server.putPart(...args);
    };
    await uploadInParts({
        api: server.api,
        file: new File([bytes(8)], "a.bin"),
        putPart: flaky,
        retryDelayMs: () => 0,
    });
    expect(server.stored.size).toBe(2);

    const small = fakeServer();
    (small.api as { startUpload: unknown }).startUpload = async () => {
        throw new ApiError("Use POST /upload", 400, false, undefined, {
            maxUploadBytes: 100,
        });
    };
    await expect(
        uploadInParts({ api: small.api, file: new File([bytes(8)], "a.bin") }),
    ).rejects.toBeInstanceOf(UseFormUpload);
});

test("aborting stops before completing", async () => {
    const server = fakeServer();
    const controller = new AbortController();
    const stopping: PutPart = async (...args) => {
        controller.abort();
        return server.putPart(...args);
    };
    await expect(
        uploadInParts({
            api: server.api,
            file: new File([bytes(8)], "a.bin"),
            putPart: stopping,
            signal: controller.signal,
        }),
    ).rejects.toHaveProperty("name", "AbortError");
    expect(server.calls).not.toContain("complete up-1");
});

test("an expired part URL is signed again before the retry", async () => {
    const server = fakeServer();
    let expired = true;
    const put: PutPart = async (...args) => {
        if (args[0].endsWith("/2") && expired) {
            expired = false;
            throw new PartError(403);
        }
        return server.putPart(...args);
    };
    await uploadInParts({
        api: server.api,
        file: new File([bytes(8)], "a.bin"),
        putPart: put,
        retryDelayMs: () => 0,
    });
    expect(server.calls).toContain("presign 2");
    expect(server.stored.size).toBe(2);
});

test("gives up after the retries run out, without completing", async () => {
    const server = fakeServer();
    await expect(
        uploadInParts({
            api: server.api,
            file: new File([bytes(8)], "a.bin"),
            putPart: async () => {
                throw new PartError(500);
            },
            retryDelayMs: () => 0,
        }),
    ).rejects.toBeInstanceOf(PartError);
    expect(server.calls).not.toContain("complete up-1");
});

test("a lost complete answer is retried, and a known digest skips hashing", async () => {
    const server = fakeServer();
    const complete = server.api.completeUpload;
    let lost = true;
    (server.api as { completeUpload: unknown }).completeUpload = async (
        id: string,
    ) => {
        if (lost) {
            lost = false;
            throw new ApiError("Bad gateway", 502);
        }
        return complete(id);
    };
    const phases: string[] = [];
    const stored = await uploadInParts({
        api: server.api,
        file: new File([bytes(8)], "a.bin"),
        putPart: server.putPart,
        retryDelayMs: () => 0,
        sha256: "f".repeat(64),
        onProgress: (p) => phases.push(p.phase),
    });
    expect(stored.id).toBe("f-1");
    expect(phases).not.toContain("hashing");
    expect(server.upload?.sha256).toBe("f".repeat(64));
});

test("a refused complete (missing parts, wrong size) is not retried", async () => {
    for (const status of [409, 422]) {
        const server = fakeServer();
        let calls = 0;
        (server.api as { completeUpload: unknown }).completeUpload =
            async () => {
                calls++;
                throw new ApiError("refused", status);
            };
        await expect(
            uploadInParts({
                api: server.api,
                file: new File([bytes(8)], "a.bin"),
                putPart: server.putPart,
                retryDelayMs: () => 0,
            }),
        ).rejects.toHaveProperty("status", status);
        expect(calls).toBe(1);
    }
});

test("when one part fails for good, the other workers stop sending", async () => {
    const server = fakeServer();
    let rejected = false;
    const startedAfter: number[] = [];
    const put: PutPart = async (url, data, onProgress, signal) => {
        const n = Number(url.split("/").pop());
        if (rejected) startedAfter.push(n);
        if (n === 1) throw new PartError(500);
        // The others are slow, so the failure lands while they run.
        await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, 20);
            signal.addEventListener("abort", () => {
                clearTimeout(timer);
                reject(signal.reason);
            });
        });
        return server.putPart(url, data, onProgress, signal);
    };
    await expect(
        uploadInParts({
            api: server.api,
            file: new File([bytes(40)], "a.bin"),
            putPart: put,
            retryDelayMs: () => 0,
        }),
    ).rejects.toBeInstanceOf(PartError);
    rejected = true;
    await Bun.sleep(100);
    expect(startedAfter).toEqual([]);
    expect(server.stored.size).toBeLessThan(10);
});
