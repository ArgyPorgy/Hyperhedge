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
            <Button size="sm" variant="secondary" onClick={openConnectModal}>
              <Wallet />
              Connect
            </Button>
          );
        }
        if (chain.unsupported) {
          return (
            <Button size="sm" variant="danger" onClick={openChainModal}>
              Wrong network
            </Button>
          );
        }
        return (
          <Button size="sm" variant="secondary" onClick={openAccountModal} className="num">
            <span className="size-1.5 rounded-full bg-positive" />
            {account.displayName}
          </Button>
        );
      }}
    </ConnectButton.Custom>
  );
}
