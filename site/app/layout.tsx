import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { Header } from "@/components/ds/shell";
import { SITE_NAME, SITE_URL } from "@/lib/site";
import "./globals.css";

// Atkinson Hyperlegible: drawn so that no character can be taken for another, which is what an answer key needs.
const text = localFont({ src: "./fonts/atkinson-hyperlegible-next-latin.woff2", variable: "--font-text", weight: "200 800", display: "swap", adjustFontFallback: false, fallback: ["Atkinson Fallback", "sans-serif"] });
const data = localFont({ src: "./fonts/atkinson-hyperlegible-mono-latin.woff2", variable: "--font-data", weight: "200 800", display: "swap", adjustFontFallback: false, fallback: ["Atkinson Mono Fallback", "ui-monospace", "Menlo", "monospace"] });

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_NAME, template: `%s | ${SITE_NAME}` },
  applicationName: SITE_NAME,
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fdfefd" },
    { media: "(prefers-color-scheme: dark)", color: "#0f1512" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${text.variable} ${data.variable}`}>
      <body>
        <div className="page">
          <Header />
          {children}
        </div>
      </body>
    </html>
  );
}
