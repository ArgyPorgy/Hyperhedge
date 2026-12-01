"use client";

import { ConnectButton } from "@rainbow-me/rainbowkit";
import { Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";

export function Connect() {
  return (
    <ConnectButton.Custom>
      {({ account, chain, openAccountModal, openChainModal, openConnectModal, mounted }) => {
        const ready = mounted;
        if (!ready) return <div className="h-8 w-28" aria-hidden />;
        if (!account || !chain) {
          return (
            <Button size="sm" variant="secondary" className="min-h-11 sm:min-h-0" onClick={openConnectModal}>
              <Wallet />
              Connect
            </Button>
          );
        }
        if (chain.unsupported) {
          return (
            <Button size="sm" variant="danger" className="min-h-11 sm:min-h-0" onClick={openChainModal}>
              Wrong network
            </Button>
          );
        }
        return (
          <Button size="sm" variant="secondary" onClick={openAccountModal} className="num min-h-11 max-w-[42vw] sm:min-h-0 sm:max-w-none">
            <span className="size-1.5 shrink-0 rounded-full bg-positive" />
            <span className="truncate">{account.displayName}</span>
          </Button>
        );
      }}
    </ConnectButton.Custom>
  );
}
