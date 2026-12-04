"use client";

import { DEFAULT_HEDGER_PARAMS, chainName, type HedgeAsset } from "@hyperhedge/shared";
import {
  erc20Abi,
  hedgerFactoryAbi,
  positionManagerAbi,
  strategyVaultAbi,
} from "@hyperhedge/shared/abis";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Address, type Hex, maxUint256, zeroAddress } from "viem";
import {
  useAccount,
  useCapabilities,
  usePublicClient,
  useSendCalls,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import { Button } from "@/components/ui/button";
import { HashChip } from "@/components/ui/hash-chip";
import { Row } from "@/components/ui/stat";
import { Banner, Empty } from "@/components/ui/states";
import { cn } from "@/lib/cn";
import {
  type CreateProgress,
  type CreateStepId,
  type EncodedCall,
  detectCreateProgress,
  encodeCreateCalls,
  firstIncomplete,
  loadStoredTxs,
  planSignatures,
  progressLabel,
  remainingCalls,
  saveStoredTx,
  vaultAcceptsTransferWithData,
  waitForCoreUser,
} from "@/lib/create-strategy";
import { CFG } from "@/lib/env";

type Props = {
  asset: HedgeAsset;
  tokenId: bigint;
  marginRaw: bigint;
  hedge: {
    hedgeBps: number;
    bandSz: bigint;
    cooldown: number;
    maxSlipBps: number;
    maxLevX100: number;
    closeOnPause: boolean;
  };
  strategyIdHex: Hex | null;
  hedger: Address | null;
  vaultOk: boolean;
  factoryOk: boolean;
};

const STEP_LABEL: Record<CreateStepId, string> = {
  "approve-usdc": "Approve USDC",
  "create-hedger": "Create Hedger + margin",
  "approve-nft": "Approve position NFT",
  register: "Register strategy",
};

const STEPS: CreateStepId[] = ["approve-usdc", "create-hedger", "approve-nft", "register"];

export function CreateStrategyPanel({
  asset,
  tokenId,
  marginRaw,
  hedge,
  strategyIdHex,
  hedger,
  vaultOk,
  factoryOk,
}: Props) {
  const router = useRouter();
  const { address, isConnected, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const write = useWriteContract();
  const { sendCallsAsync } = useSendCalls();
  const capsQuery = useCapabilities({ account: address, query: { enabled: !!address } });
  const originClient = usePublicClient({ chainId: CFG.originChainId });
  const destClient = usePublicClient({ chainId: CFG.destChainId });

  const originLabel = chainName(CFG.originChainId);
  const destLabel = chainName(CFG.destChainId);
  const usdc = CFG.usdc;

  const [busy, setBusy] = useState(false);
  const [busyStep, setBusyStep] = useState<string | null>(null);
  const [phase, setPhase] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hashes, setHashes] = useState<Partial<Record<string, Hex>>>(() =>
    loadStoredTxs(strategyIdHex ?? undefined),
  );
  const [localProgress, setLocalProgress] = useState<CreateProgress | null>(null);
  const running = useRef(false);

  useEffect(() => {
    setHashes(loadStoredTxs(strategyIdHex ?? undefined));
  }, [strategyIdHex]);

  const calls = useMemo(() => {
    if (!address || !usdc) return [] as EncodedCall[];
    return encodeCreateCalls({
      originChainId: CFG.originChainId,
      destChainId: CFG.destChainId,
      originLabel,
      destLabel,
      npm: CFG.npm,
      usdc,
      asset,
      owner: address,
      tokenId,
      marginRaw,
      hedge,
    });
  }, [address, usdc, asset, tokenId, marginRaw, hedge, originLabel, destLabel]);

  const progressQuery = useQuery({
    queryKey: [
      "create-progress",
      address,
      strategyIdHex,
      tokenId.toString(),
      asset.vault,
      hedger,
      marginRaw.toString(),
    ],
    enabled:
      !!address &&
      !!originClient &&
      !!destClient &&
      !!usdc &&
      !!strategyIdHex &&
      !!hedger &&
      hedger !== zeroAddress,
    refetchInterval: busy ? 4_000 : 12_000,
    queryFn: async () => {
      if (!originClient || !destClient || !address || !usdc || !strategyIdHex || !hedger) {
        return null;
      }
      return detectCreateProgress({
        origin: originClient,
        dest: destClient,
        owner: address,
        tokenId,
        npm: CFG.npm,
        usdc,
        vault: asset.vault,
        factory: asset.hedgerFactory,
        hedger,
        strategyId: strategyIdHex,
        marginRaw,
      });
    },
  });

  const progress: CreateProgress = localProgress ??
    progressQuery.data ?? {
      approveUsdc: false,
      createHedger: false,
      coreUserExists: false,
      approveNft: false,
      register: false,
    };

  const plan = useMemo(
    () =>
      planSignatures(
        progress,
        calls,
        capsQuery.data as Parameters<typeof planSignatures>[2],
        CFG.originChainId,
        CFG.destChainId,
        originLabel,
        destLabel,
      ),
    [progress, calls, capsQuery.data, originLabel, destLabel],
  );

  const markHash = useCallback(
    (stepId: string, hash: Hex) => {
      setHashes((h) => ({ ...h, [stepId]: hash }));
      saveStoredTx(strategyIdHex, stepId, hash);
    },
    [strategyIdHex],
  );

  async function ensureChain(target: number) {
    if (chainId !== target) await switchChainAsync({ chainId: target });
  }

  async function refreshProgress(): Promise<CreateProgress> {
    const next = await progressQuery.refetch();
    const data = next.data;
    if (data) {
      setLocalProgress(data);
      return data;
    }
    return progress;
  }

  async function runWriteStep(call: EncodedCall): Promise<Hex> {
    await ensureChain(call.chainId);
    setBusyStep(call.id);
    setPhase(call.label);

    if (call.id === "approve-usdc") {
      return write.writeContractAsync({
        address: call.to,
        abi: erc20Abi,
        functionName: "approve",
        args: [asset.hedgerFactory, maxUint256],
        chainId: call.chainId,
      });
    }
    if (call.id === "create-hedger") {
      if (!address) throw new Error("Wallet disconnected.");
      return write.writeContractAsync({
        address: call.to,
        abi: hedgerFactoryAbi,
        functionName: "create",
        args: [
          {
            originChainId: BigInt(CFG.originChainId),
            vault: asset.vault,
            tokenId,
            owner: address,
          },
          marginRaw,
          {
            ...DEFAULT_HEDGER_PARAMS,
            maxLevX100: hedge.maxLevX100,
            maxSlipBps: hedge.maxSlipBps,
          },
        ],
        value: call.value ?? 0n,
        chainId: call.chainId,
      });
    }
    if (call.id === "approve-nft") {
      return write.writeContractAsync({
        address: call.to,
        abi: positionManagerAbi,
        functionName: "approve",
        args: [asset.vault, tokenId],
        chainId: call.chainId,
      });
    }
    return write.writeContractAsync({
      address: call.to,
      abi: strategyVaultAbi,
      functionName: "register",
      args: [
        tokenId,
        {
          hedgeBps: hedge.hedgeBps,
          bandSz: hedge.bandSz,
          cooldown: hedge.cooldown,
          maxSlipBps: hedge.maxSlipBps,
          maxLevX100: hedge.maxLevX100,
          closeOnPause: hedge.closeOnPause,
        },
      ],
      chainId: call.chainId,
    });
  }

  async function runBatch(chainIdTarget: number, batchCalls: EncodedCall[], batchKey: string) {
    await ensureChain(chainIdTarget);
    setBusyStep(batchKey);
    setPhase(
      `Batch on ${chainIdTarget === CFG.originChainId ? originLabel : destLabel}: ${batchCalls
        .map((c) => c.label)
        .join(" → ")}`,
    );
    const result = await sendCallsAsync({
      chainId: chainIdTarget,
      forceAtomic: plan.atomic,
      calls: batchCalls.map((c) => ({
        to: c.to,
        data: c.data,
        value: c.value ?? 0n,
      })),
    });
    const id = result.id as Hex;
    for (const c of batchCalls) markHash(c.id, id);
    markHash(batchKey, id);
    return id;
  }

  async function awaitReceipt(call: EncodedCall, hash: Hex) {
    const client = call.chainId === CFG.originChainId ? originClient : destClient;
    if (client) await client.waitForTransactionReceipt({ hash });
  }

  async function maybeWaitCoreUser(prog: CreateProgress): Promise<CreateProgress> {
    if (!prog.createHedger || prog.coreUserExists || prog.register || !destClient || !hedger) {
      return prog;
    }
    setPhase("Waiting for HyperCore account…");
    setBusyStep("core-user");
    const ok = await waitForCoreUser(destClient, hedger, { timeoutMs: 90_000 });
    if (!ok) {
      throw new Error(
        "Hedger created, but HyperCore account is not visible yet. Wait a block and tap Create strategy again.",
      );
    }
    const next = { ...prog, coreUserExists: true };
    setLocalProgress(next);
    return next;
  }

  async function createStrategy() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      if (!vaultOk || !factoryOk) {
        throw new Error("Contracts not deployed. Owner must deploy vault and HedgerFactory first.");
      }
      if (!address || !usdc || !hedger || !strategyIdHex) {
        throw new Error("Connect a wallet and complete earlier steps first.");
      }

      let prog = await refreshProgress();
      const runPlan = planSignatures(
        prog,
        calls,
        capsQuery.data as Parameters<typeof planSignatures>[2],
        CFG.originChainId,
        CFG.destChainId,
        originLabel,
        destLabel,
      );

      for (const batch of runPlan.batches) {
        prog = await refreshProgress();
        const still = remainingCalls(
          calls.filter((c) => batch.stepIds.includes(c.id)),
          prog,
        );
        if (still.length === 0) continue;

        // Gate Base registration on HyperCore readiness.
        if (batch.chainId === CFG.originChainId) {
          prog = await maybeWaitCoreUser(prog);
        }

        if (batch.batched && still.length > 1) {
          try {
            await runBatch(batch.chainId, still, `batch-${batch.chainId}`);
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (!/sendCalls|wallet_sendCalls|method.*not.*support|does not exist|4200|AtomicityNotSupported/i.test(msg)) {
              throw e;
            }
            for (const step of still) {
              prog = await refreshProgress();
              if (progressLabel(step.id, prog) === "done") continue;
              const hash = await runWriteStep(step);
              markHash(step.id, hash);
              await awaitReceipt(step, hash);
            }
          }
        } else {
          for (const step of still) {
            prog = await refreshProgress();
            if (progressLabel(step.id, prog) === "done") continue;
            const hash = await runWriteStep(step);
            markHash(step.id, hash);
            await awaitReceipt(step, hash);
          }
        }

        if (batch.chainId === CFG.destChainId) {
          prog = await refreshProgress();
          prog = await maybeWaitCoreUser(prog);
        }
      }

      prog = await refreshProgress();
      if (prog.register) {
        setPhase("Strategy registered");
        router.push(`/s/${strategyIdHex}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Transaction failed.";
      setError(/user rejected|denied|User rejected/i.test(msg) ? "Transaction rejected in wallet." : msg);
    } finally {
      setBusy(false);
      setBusyStep(null);
      setPhase(null);
      running.current = false;
      void progressQuery.refetch();
    }
  }

  if (!isConnected) {
    return <Empty title="Connect a wallet to create the strategy." className="py-8" />;
  }

  if (!usdc) {
    return <Banner tone="warning">USDC address unavailable on this network.</Banner>;
  }

  const incomplete = firstIncomplete(progress);
  const allDone = progress.register;

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-control border border-border bg-surface-2 px-4 py-3">
        <Row
          label="Wallet signatures"
          value={
            <span className="text-sm text-text">
              {capsQuery.isPending
                ? "Checking wallet…"
                : plan.signatures === 0
                  ? "0 — ready"
                  : String(plan.signatures)}
            </span>
          }
        />
        <Row
          label="Mode"
          value={
            <span className="text-sm text-text-2">
              {capsQuery.isPending
                ? "—"
                : plan.batching
                  ? plan.atomic
                    ? "EIP-5792 atomic batches"
                    : "EIP-5792 batches"
                  : "Sequential (no batching)"}
            </span>
          }
        />
        <p className="mt-2 text-sm text-text-3">{plan.detail}</p>
        {!vaultAcceptsTransferWithData() ? (
          <p className="mt-1 text-xs text-text-3">
            Vault pulls the NFT inside register — approve + register stay as two calls (batched when
            supported). HedgerFactory.create deposits margin in the same tx.
          </p>
        ) : null}
      </div>

      {error ? <Banner tone="negative">{error}</Banner> : null}
      {phase ? (
        <Banner tone="accent">
          {phase}
          {busyStep === "core-user" ? " (usually one HyperEVM block)" : null}
        </Banner>
      ) : null}

      <ol className="divide-y divide-border rounded-control border border-border">
        {STEPS.map((id, i) => {
          const status = busyStep === id || busyStep === `batch-${calls.find((c) => c.id === id)?.chainId}`
            ? "submitting"
            : progressLabel(id, progress);
          const call = calls.find((c) => c.id === id);
          const hash = hashes[id] ?? (call ? hashes[`batch-${call.chainId}`] : undefined);
          const stepChain =
            call?.chainId ??
            (id === "approve-nft" || id === "register" ? CFG.originChainId : CFG.destChainId);
          return (
            <li
              key={id}
              className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-text-3">
                    {i + 1}/{STEPS.length}
                  </span>
                  <span className="text-sm text-text">{STEP_LABEL[id]}</span>
                  <StatusPill status={status} />
                </div>
                <span className="text-xs text-text-3">{chainName(stepChain)}</span>
                {hash ? <HashChip chainId={stepChain} hash={hash} /> : null}
              </div>
              {incomplete === id && !busy ? (
                <span className="text-xs text-accent">Resume here</span>
              ) : null}
            </li>
          );
        })}
      </ol>

      {allDone && strategyIdHex ? (
        <Button asChild variant="primary">
          <Link href={`/s/${strategyIdHex}`}>Open strategy</Link>
        </Button>
      ) : (
        <Button
          variant="primary"
          className="w-full"
          disabled={busy || !vaultOk || !factoryOk}
          onClick={() => void createStrategy()}
        >
          {busy
            ? "Creating…"
            : plan.signatures === 0 && progress.register
              ? "Open strategy"
              : plan.signatures === 0
                ? "Refresh status"
                : `Create strategy · ${plan.signatures} signature${plan.signatures === 1 ? "" : "s"}`}
        </Button>
      )}
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  const tone =
    status === "done" || status === "skipped"
      ? "bg-positive/15 text-positive"
      : status === "submitting"
        ? "bg-accent/15 text-accent"
        : status === "error"
          ? "bg-negative/15 text-negative"
          : "bg-surface-1 text-text-3";
  const label =
    status === "done"
      ? "Done"
      : status === "skipped"
        ? "Skipped"
        : status === "submitting"
          ? "Submitting"
          : status === "error"
            ? "Error"
            : "Pending";
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs", tone)}>
      {label}
    </span>
  );
}
