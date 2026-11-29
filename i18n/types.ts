import type messages from "@/messages/en.json";
import type { Locale } from "@/lib/locale";

// Lets TypeScript check message keys and the locale against en.json.
declare module "next-intl" {
    interface AppConfig {
        Locale: Locale;
        Messages: typeof messages;
    }
}
