import { cookies, headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { LOCALE_COOKIE, resolveLocale } from "@/lib/locale";

// next-intl calls this once per request. There are no /<locale>/ URLs: the
// app sits behind sign-in, so the language comes from the switcher's cookie
// or the browser's Accept-Language header.
export default getRequestConfig(async () => {
    const locale = resolveLocale(
        (await cookies()).get(LOCALE_COOKIE)?.value,
        (await headers()).get("accept-language"),
    );
    return {
        locale,
        messages: (await import(`../messages/${locale}.json`)).default,
    };
});
