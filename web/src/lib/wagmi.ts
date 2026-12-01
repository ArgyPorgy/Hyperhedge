import { connectorsForWallets } from "@rainbow-me/rainbowkit";
import {
  coinbaseWallet,
  injectedWallet,
  metaMaskWallet,
  rabbyWallet,
  rainbowWallet,
  walletConnectWallet,
} from "@rainbow-me/rainbowkit/wallets";
import { base, baseSepolia, hyperEvm } from "@hyperhedge/shared";
import { createConfig, http } from "wagmi";
import { NETWORK, RPC, WC_PROJECT_ID } from "./env";

/**
 * WalletConnect project id enables mobile deep links (MetaMask / Rainbow / WalletConnect QR).
 * Without NEXT_PUBLIC_WC_PROJECT_ID we keep injected + Coinbase + Rabby so desktop and in-app
 * browsers still connect; WC-backed wallets are omitted.
 */
const wallets = WC_PROJECT_ID
  ? [injectedWallet, metaMaskWallet, rainbowWallet, coinbaseWallet, rabbyWallet, walletConnectWallet]
  : [injectedWallet, coinbaseWallet, rabbyWallet, metaMaskWallet];

const connectors = connectorsForWallets([{ groupName: "Wallets", wallets }], {
  appName: "HyperHedge",
  projectId: WC_PROJECT_ID || "00000000000000000000000000000000",
});

export const wagmiConfig =
  NETWORK === "mainnet"
    ? createConfig({
        chains: [base, hyperEvm],
        connectors,
        transports: { [base.id]: http(RPC[base.id]), [hyperEvm.id]: http(RPC[hyperEvm.id]) },
        ssr: true,
      })
    : createConfig({
        chains: [baseSepolia],
        connectors,
        transports: { [baseSepolia.id]: http(RPC[baseSepolia.id]) },
        ssr: true,
      });
