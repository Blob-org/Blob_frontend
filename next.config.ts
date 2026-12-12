import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// Where this server forwards /api/* (api_gateway). Read when the app is
// built, so the Docker image takes it as a build argument.
const gatewayUrl = process.env.GATEWAY_URL ?? "http://localhost:8080";

const nextConfig: NextConfig = {
    // A self-contained server in .next/standalone, for the Docker image.
    output: "standalone",
    experimental: {
        // Next buffers request bodies it proxies and cuts them off at 10 MB by
        // default. Uploads may be up to 25 MB (blob_storage's limit), so allow
        // a little more and let blob_storage answer 413 for anything bigger.
        proxyClientMaxBodySize: "30mb",
    },
    // The browser calls its own origin for the API, so there's no CORS and
    // the refresh cookie is first-party on any host the app is opened on.
    // Only large-file parts go cross-origin, straight to S3 (ADR 0012).
    async rewrites() {
        return [
            { source: "/api/:path*", destination: `${gatewayUrl}/api/:path*` },
        ];
    },
};

// Loads i18n/request.ts, which picks the language and its messages.
const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

export default withNextIntl(nextConfig);
