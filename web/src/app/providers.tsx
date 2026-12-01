"use client";

import { darkTheme, RainbowKitProvider, type Theme } from "@rainbow-me/rainbowkit";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Tooltip } from "radix-ui";
import { type ReactNode, useState } from "react";
import { WagmiProvider } from "wagmi";
import { LiveProvider } from "@/lib/live";
import { wagmiConfig } from "@/lib/wagmi";
import "@rainbow-me/rainbowkit/styles.css";

const base = darkTheme({
  accentColor: "#22D3EE",
  accentColorForeground: "#07090C",
  borderRadius: "small",
  overlayBlur: "none",
  fontStack: "system",
});

const theme: Theme = {
  ...base,
  colors: {
    ...base.colors,
    modalBackground: "#0C1015",
    modalBorder: "#1A212B",
    modalText: "#E7ECF2",
    modalTextSecondary: "#8A96A3",
    modalTextDim: "#5C6773",
    profileForeground: "#0C1015",
    actionButtonSecondaryBackground: "#11161D",
    closeButtonBackground: "#11161D",
    closeButton: "#8A96A3",
    generalBorder: "#1A212B",
    generalBorderDim: "#1A212B",
    menuItemBackground: "#11161D",
    connectButtonBackground: "#11161D",
    connectButtonInnerBackground: "#0C1015",
    connectButtonText: "#E7ECF2",
    modalBackdrop: "rgba(7, 9, 12, 0.8)",
  },
  shadows: {
    connectButton: "none",
    dialog: "none",
    profileDetailsAction: "none",
    selectedOption: "none",
    selectedWallet: "none",
    walletLogo: "none",
  },
  fonts: { body: "var(--font-geist-sans), ui-sans-serif, system-ui, sans-serif" },
};

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 10_000, refetchOnWindowFocus: false, retry: 1 },
        },
      }),
  );
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={client}>
        <RainbowKitProvider
          theme={theme}
          modalSize="compact"
          coolMode={false}
          appInfo={{ appName: "HyperHedge", learnMoreUrl: undefined }}
        >
          <Tooltip.Provider delayDuration={300}>
            <LiveProvider>{children}</LiveProvider>
          </Tooltip.Provider>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
