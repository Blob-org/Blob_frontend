import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
// Fonts are self-hosted from npm, so builds don't need Google Fonts.
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./tokens.css";
import "./globals.css";
import { AuthProvider } from "./providers";

export async function generateMetadata(): Promise<Metadata> {
    const t = await getTranslations("metadata");
    return { title: t("title"), description: t("description") };
}

export default async function RootLayout({ children }: LayoutProps<"/">) {
    const locale = await getLocale();
    return (
        <html lang={locale}>
            <body>
                {/* Passes the locale and its messages to client components. */}
                <NextIntlClientProvider>
                    <AuthProvider>{children}</AuthProvider>
                </NextIntlClientProvider>
            </body>
        </html>
    );
}
