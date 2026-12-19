import { expect, test } from "bun:test";
import { ApiError, createApi } from "./api";
import { formatBytes } from "./format";

type Call = { url: string; init: RequestInit; auth: string | null };

// A scripted fetch: each call takes the next response, and records what was
// sent.
function fakeFetch(responses: (() => Response)[]) {
    const calls: Call[] = [];
    const fetch = async (url: string, init: RequestInit = {}) => {
        calls.push({
            url,
            init,
            auth: new Headers(init.headers).get("Authorization"),
        });
        const next = responses.shift();
        if (!next) throw new Error(`Unexpected request to ${url}`);
        return next();
    };
    return { fetch, calls };
}

const ok = (body: unknown) => () => Response.json(body);
const status =
    (code: number, body: unknown = { error: `E${code}` }) =>
    () =>
        Response.json(body, { status: code });

test("login stores the token and sends it with later requests", async () => {
    const { fetch, calls } = fakeFetch([
        ok({ accessToken: "t1" }),
        ok({ files: [] }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    await api.login("me@example.com", "password123");
    expect(api.isSignedIn).toBe(true);
    expect(await api.listFiles()).toEqual([]);

    expect(calls[0]?.url).toBe("http://gw/api/auth/login");
    expect(calls[0]?.init.credentials).toBe("include");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
        email: "me@example.com",
        password: "password123",
    });
    expect(calls[1]?.url).toBe("http://gw/api/blob/files");
    expect(calls[1]?.auth).toBe("Bearer t1");
});

test("an expired token is refreshed once and the request retried", async () => {
    const { fetch, calls } = fakeFetch([
        ok({ accessToken: "old" }),
        status(401),
        ok({ accessToken: "new" }),
        ok({ id: "u1", email: "me@example.com", mfaEnabled: false }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });
    await api.login("me@example.com", "password123");

    expect(await api.me()).toEqual({
        id: "u1",
        email: "me@example.com",
        mfaEnabled: false,
    });
    expect(calls.map((c) => c.url.replace("http://gw", ""))).toEqual([
        "/api/auth/login",
        "/api/auth/me",
        "/api/auth/refresh",
        "/api/auth/me",
    ]);
    expect(calls[1]?.auth).toBe("Bearer old");
    expect(calls[3]?.auth).toBe("Bearer new");
});

test("a failed refresh signs out and surfaces 401", async () => {
    const { fetch } = fakeFetch([
        ok({ accessToken: "old" }),
        status(401),
        status(401),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });
    await api.login("me@example.com", "password123");

    const error = await api.listFiles().catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(401);
    expect(api.isSignedIn).toBe(false);
});

test("concurrent refreshes share one request", async () => {
    // auth_service revokes every session if a rotated refresh cookie is
    // reused, so two parallel refreshes would sign the user out.
    const { fetch, calls } = fakeFetch([ok({ accessToken: "t" })]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    expect(await Promise.all([api.refresh(), api.refresh()])).toEqual([
        true,
        true,
    ]);
    expect(calls).toHaveLength(1);
});

test("refresh without a valid cookie reports signed out", async () => {
    const { fetch } = fakeFetch([status(401)]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    expect(await api.refresh()).toBe(false);
    expect(api.isSignedIn).toBe(false);
});

test("errors carry the server's message and status", async () => {
    const { fetch } = fakeFetch([
        status(409, { error: "Email already registered" }),
        status(500, "not json"),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    const conflict = await api.register("a@b.c", "password123").catch((e) => e);
    expect(conflict).toMatchObject({
        status: 409,
        message: "Email already registered",
    });

    const broken = await api.login("a@b.c", "password123").catch((e) => e);
    expect(broken).toMatchObject({
        status: 500,
        message: "Request failed (500)",
    });
});

test("uploads send the file as multipart form data", async () => {
    const { fetch, calls } = fakeFetch([
        ok({ accessToken: "t" }),
        ok({ id: "f1", name: "a.txt" }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });
    await api.login("me@example.com", "password123");

    await api.uploadFile(new File(["hi"], "a.txt"));
    const body = calls[1]?.init.body;
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get("file")).toBeInstanceOf(File);
    expect(calls[1]?.init.method).toBe("POST");
});

test("logout clears the token even if the request fails", async () => {
    const { fetch } = fakeFetch([
        ok({ accessToken: "t" }),
        () => {
            throw new TypeError("network down");
        },
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });
    await api.login("me@example.com", "password123");

    await api.logout().catch(() => {});
    expect(api.isSignedIn).toBe(false);
});

test("download ids are escaped into the path", async () => {
    const { fetch, calls } = fakeFetch([ok({ url: "http://s3/x" })]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    await api.getDownloadLink("../../x");
    expect(calls[0]?.url).toBe("http://gw/api/blob/download/..%2F..%2Fx");
});

test("deleteFile sends DELETE with the token and an escaped id", async () => {
    const { fetch, calls } = fakeFetch([
        ok({ accessToken: "t" }),
        () => new Response(null, { status: 204 }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });
    await api.login("me@example.com", "password123");

    await api.deleteFile("a/b");
    expect(calls[1]?.url).toBe("http://gw/api/blob/files/a%2Fb");
    expect(calls[1]?.init.method).toBe("DELETE");
    expect(calls[1]?.auth).toBe("Bearer t");
});

test("deleteAccount refreshes, sends the password and signs out", async () => {
    const { fetch, calls } = fakeFetch([
        ok({ accessToken: "fresh" }),
        () => new Response(null, { status: 204 }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    await api.deleteAccount("password123");
    expect(calls[0]?.url).toBe("http://gw/api/auth/refresh");
    expect(calls[1]?.url).toBe("http://gw/api/auth/me");
    expect(calls[1]?.init.method).toBe("DELETE");
    expect(calls[1]?.auth).toBe("Bearer fresh");
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
        password: "password123",
    });
    expect(api.isSignedIn).toBe(false);
});

test("a wrong password on deleteAccount keeps the user signed in", async () => {
    const { fetch } = fakeFetch([
        ok({ accessToken: "fresh" }),
        status(401, { error: "Wrong password" }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    const error = await api.deleteAccount("nope").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toBe("Wrong password");
    expect(api.isSignedIn).toBe(true);
});

test("deleteAccount reports an expired session without calling DELETE", async () => {
    const { fetch, calls } = fakeFetch([status(401)]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    const error = await api.deleteAccount("password123").catch((e) => e);
    expect(error.status).toBe(401);
    expect(calls).toHaveLength(1);
    expect(api.isSignedIn).toBe(false);
});

test("login with MFA on returns the mfaToken and doesn't sign in", async () => {
    const { fetch } = fakeFetch([ok({ mfaRequired: true, mfaToken: "m1" })]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    expect(await api.login("me@example.com", "password123")).toEqual({
        mfaRequired: true,
        mfaToken: "m1",
    });
    expect(api.isSignedIn).toBe(false);
});

test("login without MFA signs in and says so", async () => {
    const { fetch } = fakeFetch([ok({ accessToken: "t" })]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    expect(await api.login("me@example.com", "password123")).toEqual({
        mfaRequired: false,
    });
    expect(api.isSignedIn).toBe(true);
});

test("loginMfa sends the token and code, then signs in", async () => {
    const { fetch, calls } = fakeFetch([ok({ accessToken: "t2" })]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    await api.loginMfa("m1", "123456");
    expect(calls[0]?.url).toBe("http://gw/api/auth/login/mfa");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
        mfaToken: "m1",
        code: "123456",
    });
    expect(api.isSignedIn).toBe(true);
});

test("loginMfa errors say whether to start over", async () => {
    const { fetch } = fakeFetch([
        status(401, { error: "Invalid code" }),
        status(401, { error: "Your sign-in expired.", restart: true }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    const wrong = await api.loginMfa("m1", "000000").catch((e) => e);
    expect(wrong).toBeInstanceOf(ApiError);
    expect(wrong.restart).toBe(false);
    const expired = await api.loginMfa("m1", "000000").catch((e) => e);
    expect(expired.restart).toBe(true);
    expect(api.isSignedIn).toBe(false);
});

test("mfaSetup returns the secret and link", async () => {
    const setup = { secret: "JBSW", otpauthUrl: "otpauth://totp/x" };
    const { fetch, calls } = fakeFetch([ok({ accessToken: "t" }), ok(setup)]);
    const api = createApi({ baseUrl: "http://gw", fetch });
    await api.login("me@example.com", "password123");

    expect(await api.mfaSetup()).toEqual(setup);
    expect(calls[1]?.url).toBe("http://gw/api/auth/mfa/setup");
    expect(calls[1]?.init.method).toBe("POST");
    expect(calls[1]?.auth).toBe("Bearer t");
});

test("mfaEnable returns the recovery codes; a wrong code keeps the user signed in", async () => {
    const { fetch, calls } = fakeFetch([
        ok({ accessToken: "a" }),
        status(401, { error: "Invalid code" }),
        ok({ accessToken: "b" }),
        ok({ recoveryCodes: ["abcde-fghij"] }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    const wrong = await api.mfaEnable("000000").catch((e) => e);
    expect(wrong.status).toBe(401);
    expect(api.isSignedIn).toBe(true);

    expect(await api.mfaEnable("123456")).toEqual(["abcde-fghij"]);
    expect(calls[3]?.url).toBe("http://gw/api/auth/mfa/enable");
    expect(calls[3]?.auth).toBe("Bearer b");
    expect(JSON.parse(String(calls[3]?.init.body))).toEqual({
        code: "123456",
    });
});

test("mfaDisable sends the password and code", async () => {
    const { fetch, calls } = fakeFetch([
        ok({ accessToken: "a" }),
        () => new Response(null, { status: 204 }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    await api.mfaDisable("password123", "123456");
    expect(calls[1]?.url).toBe("http://gw/api/auth/mfa/disable");
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
        password: "password123",
        code: "123456",
    });
    expect(api.isSignedIn).toBe(true);
});

test("deleteAccount sends the code when given one", async () => {
    const { fetch, calls } = fakeFetch([
        ok({ accessToken: "a" }),
        () => new Response(null, { status: 204 }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    await api.deleteAccount("password123", "123456");
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
        password: "password123",
        code: "123456",
    });
});

test("formatBytes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(25 * 1024 * 1024)).toBe("25 MB");
});

test("with an empty baseUrl, calls go to the page's own origin", async () => {
    const { fetch, calls } = fakeFetch([ok({ files: [] })]);
    const api = createApi({ baseUrl: "", fetch });

    await api.listFiles();
    expect(calls[0]?.url).toBe("/api/blob/files");
});

test("errors carry the server's code when it sends one", async () => {
    const { fetch } = fakeFetch([
        status(401, {
            error: "Invalid email or password",
            code: "invalid_credentials",
        }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });
    const error = await api.login("me@example.com", "nope").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe("invalid_credentials");
    expect(error.message).toBe("Invalid email or password");
});

test("sign-up leaves the user signed out until the email is confirmed", async () => {
    const { fetch, calls } = fakeFetch([
        () =>
            Response.json(
                {
                    id: "u1",
                    email: "me@example.com",
                    verificationRequired: true,
                    emailSent: true,
                },
                { status: 201 },
            ),
        ok({ verified: true }),
        () => Response.json({ accepted: true }, { status: 202 }),
        status(403, {
            error: "Confirm your email address first",
            code: "email_not_verified",
        }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    expect(
        (await api.register("me@example.com", "password123")).emailSent,
    ).toBe(true);
    expect(api.isSignedIn).toBe(false);

    await api.verifyEmail("tok", "password123");
    expect(calls[1]?.url).toBe("http://gw/api/auth/verify-email");
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
        token: "tok",
        password: "password123",
    });

    await api.resendVerification("me@example.com");
    expect(calls[2]?.url).toBe("http://gw/api/auth/verify-email/resend");

    const refused = await api
        .login("me@example.com", "password123")
        .catch((error) => error);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused.code).toBe("email_not_verified");
    expect(api.isSignedIn).toBe(false);
});

test("forgot and reset password call auth_service and sign nobody in", async () => {
    const { fetch, calls } = fakeFetch([
        () => Response.json({ accepted: true }, { status: 202 }),
        ok({ reset: true }),
        status(400, {
            error: "This password reset link is invalid, used or expired. Ask for a new one",
            code: "invalid_reset_link",
        }),
    ]);
    const api = createApi({ baseUrl: "http://gw", fetch });

    await api.forgotPassword("me@example.com");
    expect(calls[0]?.url).toBe("http://gw/api/auth/password/forgot");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
        email: "me@example.com",
    });

    await api.resetPassword("tok", "new passphrase");
    expect(calls[1]?.url).toBe("http://gw/api/auth/password/reset");
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
        token: "tok",
        password: "new passphrase",
    });
    expect(api.isSignedIn).toBe(false);

    const refused = await api
        .resetPassword("tok", "new passphrase")
        .catch((error) => error);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused.code).toBe("invalid_reset_link");
});
