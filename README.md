# Blob_frontend

Web app for the Blob_storage system: sign up, sign in, upload files and download them again. Built with Next.js (App Router) and run with Bun.

```
Browser ──pages + /api/*──▶ blob_frontend (Next.js, :5173)
                               │  rewrite /api/* (server side)
                               ▼
                            api_gateway (:8080)
                               ├── /api/auth/*  ──▶ auth_service  (:4000)  register, login, refresh, logout, me
                               └── /api/blob/*  ──▶ blob_storage  (:3000)  upload, list files, download links
Browser ──presigned link──▶ S3 (the file itself)
```

The browser only talks to this app's own address: it calls `/api/...` here, and the Next.js server forwards those requests to api_gateway. So there is no CORS, and the app works the same whether you open it at `localhost`, `127.0.0.1`, `0.0.0.0` or your machine's network IP. Downloads go straight from S3 to the browser through a short-lived presigned link.

## Requirements

- Bun v1.3 or newer
- auth_service, Blob_storage and api_gateway running (see their READMEs)

## Getting started

```bash
bun install
bun run dev   # http://localhost:5173
```

### Environment

Both are read at **build time** (Next.js bakes them into the build), so restart `bun run dev` or rebuild the image after changing them.

| Variable | Default | Purpose |
| --- | --- | --- |
| `GATEWAY_URL` | `http://localhost:8080` (`http://gateway:8080` in Docker) | Where this server forwards `/api/*`. Only the Next.js server uses it; the browser never sees it. |
| `NEXT_PUBLIC_MAX_UPLOAD_BYTES` | `26214400` (25 MB) | Files up to this go up in one form POST; larger ones go straight to S3 in parts. Keep it equal to blob_storage's `MAX_UPLOAD_BYTES`; if they differ, the server's answer corrects it. |
| `NEXT_PUBLIC_MAX_FILE_BYTES` | `5368709120` (5 GiB) | Largest file, checked before uploading. Keep it equal to blob_storage's `MAX_MULTIPART_BYTES`. |

Run api_gateway with `TRUST_PROXY=true` (its compose file does), so it rate limits by the browser's address that this server forwards in `X-Forwarded-For` instead of by this server's address.

### Run everything with Docker

Start the stacks in this order. auth_service's creates the shared `blob-storage` network the others join; this one reaches the gateway on it as `gateway`:

```bash
cd ../Blob_auth  && docker compose up -d --build   # :4000
cd ../Blob_storage  && docker compose up -d --build   # :3000, S3Mock on :9090
cd ../Blob_api_gateway && docker compose up -d --build   # :8080
cd ../Blob_frontend && docker compose up -d --build   # :5173
```

Then open http://localhost:5173 and create an account.

## How sign-in works

| Token | Where it lives |
| --- | --- |
| Access token (15 min) | Only in memory, in `lib/api.ts`. Sent as `Authorization: Bearer …`. |
| Refresh token (14 days) | `httpOnly` cookie set by auth_service through the gateway. JavaScript can't read it. |

- **Reload:** the in-memory token is gone, so `AuthProvider` (`app/providers.tsx`) calls `POST /api/auth/refresh` with the cookie to get a new one before deciding whether you're signed in.
- **Expired token:** any request that gets `401` refreshes once and retries. If the refresh fails, you're sent to `/login`.
- **One refresh at a time:** auth_service rotates the refresh cookie on every refresh and revokes every session if an old one is reused. Parallel refreshes would trip that, so they share a single request.

The cookie is set on this app's own address (auth_service's response passes back through the gateway and this server), so the browser treats it as first-party and sends it with every `/api/*` call, whatever host name you opened the app with.

## Project layout

| Path | What it is |
| --- | --- |
| `app/page.tsx` | Files page (signed in only): upload button and file table. |
| `app/login/`, `app/register/` | Sign-in and sign-up pages, both using `components/AuthForm.tsx`. |
| `app/providers.tsx` | `AuthProvider` / `useAuth()`: session state, restores the session on load. |
| `components/FilesPanel.tsx` | Lists, uploads and downloads files; maps 401/413/502 to messages. |
| `lib/api.ts` | `createApi()`: every call to the gateway, token handling, refresh-and-retry. |
| `lib/format.ts` | Byte and date formatting, upload limit. |
| `lib/api.test.ts` | Tests for the API client with a scripted `fetch`. |
| `app/tokens.css` | Design tokens (colour with light and dark themes, spacing, radius, shadows, type) from the Blob Design System Figma file. Change values there first, then here; names match the Figma variables' code syntax. |
| `app/globals.css` | All styles, built only from the tokens in `tokens.css`. |
| `Dockerfile`, `compose.yaml` | Standalone Next.js image and the local Docker stack. |

## Checks

| Command | What it does |
| --- | --- |
| `bun test` | Runs the tests. |
| `bun run typecheck` | Generates route types, then `tsc --noEmit`. |
| `bun run lint` / `lint:fix` | Biome |
| `bun run build` | Production build. |

Husky runs Biome on commit. On push, it checks the branch name and runs typecheck and tests. GitHub Actions also runs the build.

**Security** (`.github/workflows/security.yml`, on every PR, on push to `main` and weekly):

| Job | What it checks |
| --- | --- |
| `secrets (gitleaks)` | No secrets anywhere in the git history. |
| `dependencies (bun audit)` | No known vulnerabilities of moderate severity or above in the dependencies. One dev-only advisory is ignored; the reason is in Blob_infra's `reusable-security.yml`. |
| `codeql (…)` | Static analysis of the TypeScript and of the workflow files. Findings appear under the repo's **Security → Code scanning**. Skipped (not failed) where code scanning isn't available. |
| `image (trivy)` | Builds the Docker image and fails on HIGH or CRITICAL vulnerabilities that have a fix, or on secrets baked into the image. |

Dependabot (`.github/dependabot.yml`) opens weekly update PRs for dependencies, the base image and the GitHub Actions. It skips releases younger than 14 days. Each release gets an SBOM (`sbom.cdx.json`, CycloneDX) listing everything in the image.

**Static analysis** (`.github/workflows/static-analysis.yml`, on every PR and on push to `main`): Semgrep's security rules, plus actionlint, shellcheck, hadolint and Trivy misconfiguration checks for whichever workflows, scripts and Dockerfiles the repo has. What each covers and how to accept a finding: [Blob_infra](https://github.com/Blob-org/Blob_infra#what-static-analysis-runs-where).

## PR rules

The branch-name, PR, security and static-analysis checks are shared: each workflow here calls its version in [Blob_infra](https://github.com/Blob-org/Blob_infra#shared-workflows) pinned by commit SHA (Dependabot proposes a new release on its weekly run once it is 14 days old), so a check is changed there, not here. In branch protection they are named `pr-checks / labels`, `pr-checks / issue` and `branch-name / branch-name`.

Same as auth_service: branches are named `<feat|fix|docs|chore>/<issue number>-short-slug`, and a PR needs a type label (`feature`, `enhancement`, `bug`, `documentation`) and a reference to an open issue. With Claude Code, "ship this" uses the `ship-pr` skill in `.claude/skills/`.
