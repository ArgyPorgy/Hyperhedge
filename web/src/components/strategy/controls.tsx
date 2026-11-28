"use client";

import { isDeployed, type ApiStrategy } from "@hyperhedge/shared";
import { strategyVaultAbi } from "@hyperhedge/shared/abis";
import { useState } from "react";
import { useAccount, useSwitchChain, useWriteContract } from "wagmi";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { HashChip } from "@/components/ui/hash-chip";
import { Banner } from "@/components/ui/states";
import { CFG } from "@/lib/env";

export function StrategyControls({ strategy }: { strategy: ApiStrategy }) {
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const write = useWriteContract();
  const [confirm, setConfirm] = useState<"pause" | "resume" | "close" | "withdraw" | "collect" | null>(null);
  const [lastHash, setLastHash] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const isOwner = address && address.toLowerCase() === strategy.owner.toLowerCase();
  const vaultReady = isDeployed(CFG.vault);
  const origin = CFG.originChainId;
  const chainLabel = CFG.network === "mainnet" ? "Base" : "Base Sepolia";

  async function run(fn: "pause" | "resume" | "close" | "withdraw" | "collect") {
    setErr(null);
    setConfirm(null);
    if (!vaultReady) {
      setErr("Vault not deployed. Owner must deploy StrategyVault before controls work.");
      return;
    }
    try {
      if (chainId !== origin) await switchChainAsync({ chainId: origin });
      const hash = await write.writeContractAsync({
        address: CFG.vault,
        abi: strategyVaultAbi,
        functionName: fn,
        args: [strategy.id as `0x${string}`],
        chainId: origin,
      });
      setLastHash(hash);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Transaction failed.");
    }
  }

  if (!isOwner) {
    return <p className="px-5 py-4 text-sm text-text-3">Connect the strategy owner wallet to run controls.</p>;
  }

  const busy = write.isPending;
  const closed = strategy.status === "closed" || strategy.status === "withdrawn";

  return (
    <div className="flex flex-col gap-3 px-5 py-4">
      {!vaultReady ? (
        <Banner tone="warning">Vault address is zero. Controls are disabled until the owner deploys.</Banner>
      ) : null}
      {err ? <Banner tone="negative">{err}</Banner> : null}
      {lastHash ? (
        <div className="flex items-center gap-2 text-sm text-text-2">
          Tx <HashChip chainId={origin} hash={lastHash} />
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {strategy.status === "active" ? (
          <Button size="sm" disabled={busy || !vaultReady} chain={chainLabel} onClick={() => setConfirm("pause")}>
            Pause
          </Button>
        ) : null}
        {strategy.status === "paused" ? (
          <Button size="sm" variant="primary" disabled={busy || !vaultReady} chain={chainLabel} onClick={() => setConfirm("resume")}>
            Resume
          </Button>
        ) : null}
        <Button size="sm" disabled={busy || !vaultReady || closed} chain={chainLabel} onClick={() => setConfirm("collect")}>
          Collect fees
        </Button>
        <Button size="sm" variant="danger" disabled={busy || !vaultReady || closed} chain={chainLabel} onClick={() => setConfirm("close")}>
          Close
        </Button>
        {strategy.status === "closed" ? (
          <Button size="sm" variant="danger" disabled={busy || !vaultReady} chain={chainLabel} onClick={() => setConfirm("withdraw")}>
            Withdraw NFT
          </Button>
        ) : null}
      </div>

      <Dialog
        open={confirm != null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={
          confirm === "pause"
            ? "Pause strategy"
            : confirm === "resume"
              ? "Resume strategy"
              : confirm === "close"
                ? "Close strategy"
                : confirm === "withdraw"
                  ? "Withdraw position NFT"
                  : "Collect fees"
        }
        description={
          confirm === "close"
            ? "Closes the hedge and stops callbacks. Withdraw the NFT in a second step."
            : confirm === "withdraw"
              ? "Returns the Uniswap NFT to the owner wallet."
              : undefined
        }
      >
        <div className="flex justify-end gap-2 pt-2">
          <Button size="sm" onClick={() => setConfirm(null)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant={confirm === "close" || confirm === "withdraw" ? "danger" : "primary"}
            chain={chainLabel}
            onClick={() => confirm && run(confirm)}
          >
            Confirm
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
