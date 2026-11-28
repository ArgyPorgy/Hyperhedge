import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Nav } from "@/components/shell/nav";
import { StatusBanners } from "@/components/shell/status-banners";
import { Providers } from "./providers";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "HyperHedge", template: "%s · HyperHedge" },
  description: "Delta-neutral Uniswap v3 positions: Reactive Network keeps a Hyperliquid short sized to the LP's ETH.",
};

export const viewport: Viewport = { themeColor: "#07090C", colorScheme: "dark" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="min-h-dvh">
        <Providers>
          <Nav />
          <StatusBanners />
          <main className="mx-auto max-w-[1240px] px-6 pt-6 pb-16">{children}</main>
        </Providers>
      </body>
    </html>
  );
}
