import { connectorsForWallets } from "@rainbow-me/rainbowkit";
import {
  injectedWallet,
  metaMaskWallet,
  rabbyWallet,
  rainbowWallet,
  walletConnectWallet,
} from "@rainbow-me/rainbowkit/wallets";
import { base, baseSepolia, hyperEvm } from "@hyperhedge/shared";
import { createConfig, http } from "wagmi";
import { NETWORK, RPC, WC_PROJECT_ID } from "./env";

// Coinbase's connector pulls @x402 payment SDKs that are unused here; keep the wallet list to MetaMask/Rabby/injected.
const connectors = connectorsForWallets(
  WC_PROJECT_ID
    ? [{ groupName: "Wallets", wallets: [metaMaskWallet, rabbyWallet, rainbowWallet, walletConnectWallet] }]
    : [{ groupName: "Browser wallets", wallets: [injectedWallet, rabbyWallet, metaMaskWallet] }],
  { appName: "HyperHedge", projectId: WC_PROJECT_ID || "unset" },
);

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
