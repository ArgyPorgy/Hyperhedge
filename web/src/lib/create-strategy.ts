import { DEFAULT_HEDGER_PARAMS, type HedgeAsset } from "@hyperhedge/shared";
import {
  erc20Abi,
  hedgerFactoryAbi,
  positionManagerAbi,
  strategyVaultAbi,
} from "@hyperhedge/shared/abis";
import {
  type Address,
  type Hex,
  type PublicClient,
  encodeFunctionData,
  maxUint256,
  zeroAddress,
} from "viem";
import { npmExtraAbi } from "./abis";

/** HyperCore precompile: coreUserExists(address) → bool. */
export const CORE_USER_EXISTS = "0x0000000000000000000000000000000000000810" as const;

export type CreateStepId =
  | "approve-usdc"
  | "create-hedger"
  | "approve-nft"
  | "register";

export type CreateStepStatus = "pending" | "ready" | "submitting" | "done" | "skipped" | "error";

export type CreateProgress = {
  /** USDC allowance to factory is enough for margin. */
  approveUsdc: boolean;
  /** Predicted hedger already has bytecode. */
  createHedger: boolean;
  /** HyperCore account exists (needed before first hedge). */
  coreUserExists: boolean;
  /** Vault is approved for the NFT (or already owns it). */
  approveNft: boolean;
  /** Vault strategy status != None (NFT pulled). */
  register: boolean;
};

export type EncodedCall = {
  id: CreateStepId;
  chainId: number;
  label: string;
  to: Address;
  data: Hex;
  value?: bigint;
};

export type SignaturePlan = {
  /** Wallet advertises wallet_sendCalls for the needed chain(s). */
  batching: boolean;
  /** Atomic batching available on every chain that still has work. */
  atomic: boolean;
  /** How many wallet prompts the user should expect for remaining work. */
  signatures: number;
  /** Human-readable breakdown, e.g. "1 HyperEVM batch + 1 Base batch". */
  detail: string;
  batches: Array<{
    chainId: number;
    chainLabel: string;
    stepIds: CreateStepId[];
    /** True when this chain will be sent via sendCalls. */
    batched: boolean;
  }>;
};

export type HedgeParamsInput = {
  hedgeBps: number;
  bandSz: bigint;
  cooldown: number;
  maxSlipBps: number;
  maxLevX100: number;
  closeOnPause: boolean;
};

export type CreateEncodeArgs = {
  originChainId: number;
  destChainId: number;
  originLabel: string;
  destLabel: string;
  npm: Address;
  usdc: Address;
  asset: HedgeAsset;
  owner: Address;
  tokenId: bigint;
  marginRaw: bigint;
  hedge: HedgeParamsInput;
  /** Optional HYPE for Hedger callback fees (HyperEVM native). */
  hypeFunding?: bigint;
};

const STEP_ORDER: CreateStepId[] = ["approve-usdc", "create-hedger", "approve-nft", "register"];

export function stepIndex(id: CreateStepId): number {
  return STEP_ORDER.indexOf(id);
}

/** Vault refuses unsolicited NFT transfers; register() pulls via approve. No transfer-with-data path. */
export function vaultAcceptsTransferWithData(): boolean {
  return false;
}

/** Factory create(Bind, usdcAmount, params) deposits margin in the same call. */
export function factoryCreateIncludesDeposit(): boolean {
  return true;
}

export function encodeCreateCalls(args: CreateEncodeArgs): EncodedCall[] {
  const {
    originChainId,
    destChainId,
    npm,
    usdc,
    asset,
    owner,
    tokenId,
    marginRaw,
    hedge,
    hypeFunding = 0n,
  } = args;

  const hedgeParams = {
    hedgeBps: hedge.hedgeBps,
    bandSz: hedge.bandSz,
    cooldown: hedge.cooldown,
    maxSlipBps: hedge.maxSlipBps,
    maxLevX100: hedge.maxLevX100,
    closeOnPause: hedge.closeOnPause,
  };
  const hedgerParams = {
    ...DEFAULT_HEDGER_PARAMS,
    maxLevX100: hedge.maxLevX100,
    maxSlipBps: hedge.maxSlipBps,
  };

  return [
    {
      id: "approve-usdc",
      chainId: destChainId,
      label: "Approve USDC",
      to: usdc,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [asset.hedgerFactory, maxUint256],
      }),
    },
    {
      id: "create-hedger",
      chainId: destChainId,
      label: "Create Hedger + margin",
      to: asset.hedgerFactory,
      value: hypeFunding,
      data: encodeFunctionData({
        abi: hedgerFactoryAbi,
        functionName: "create",
        args: [
          {
            originChainId: BigInt(originChainId),
            vault: asset.vault,
            tokenId,
            owner,
          },
          marginRaw,
          hedgerParams,
        ],
      }),
    },
    {
      id: "approve-nft",
      chainId: originChainId,
      label: "Approve position NFT",
      to: npm,
      data: encodeFunctionData({
        abi: positionManagerAbi,
        functionName: "approve",
        args: [asset.vault, tokenId],
      }),
    },
    {
      id: "register",
      chainId: originChainId,
      label: "Register strategy",
      to: asset.vault,
      data: encodeFunctionData({
        abi: strategyVaultAbi,
        functionName: "register",
        args: [tokenId, hedgeParams],
      }),
    },
  ];
}

export function remainingCalls(calls: EncodedCall[], progress: CreateProgress): EncodedCall[] {
  return calls.filter((c) => {
    if (c.id === "approve-usdc") return !progress.approveUsdc;
    if (c.id === "create-hedger") return !progress.createHedger;
    if (c.id === "approve-nft") return !progress.approveNft;
    if (c.id === "register") return !progress.register;
    return true;
  });
}

/** Capabilites map from wagmi useCapabilities (chainId → caps). */
export type CapsMap = Record<number, { atomic?: { status?: string } } | undefined> | undefined;

export function chainHasSendCalls(caps: CapsMap, chainId: number): boolean {
  if (!caps) return false;
  const entry = caps[chainId];
  return entry != null && typeof entry === "object";
}

export function chainHasAtomic(caps: CapsMap, chainId: number): boolean {
  const status = caps?.[chainId]?.atomic?.status;
  return status === "supported";
}

/**
 * Signature count for remaining work.
 * With batching: one prompt per chain that still has calls (HyperEVM then Base).
 * Without: one prompt per remaining call.
 */
export function planSignatures(
  progress: CreateProgress,
  calls: EncodedCall[],
  caps: CapsMap,
  originChainId: number,
  destChainId: number,
  originLabel: string,
  destLabel: string,
): SignaturePlan {
  const remaining = remainingCalls(calls, progress);
  if (remaining.length === 0) {
    return {
      batching: false,
      atomic: false,
      signatures: 0,
      detail: "All steps complete on-chain.",
      batches: [],
    };
  }

  const byChain = new Map<number, EncodedCall[]>();
  for (const c of remaining) {
    const list = byChain.get(c.chainId) ?? [];
    list.push(c);
    byChain.set(c.chainId, list);
  }

  // Prefer dest (HyperEVM) before origin (Base) — contracts want hedger + core user first.
  const chainOrder = [destChainId, originChainId].filter((id) => byChain.has(id));
  for (const id of byChain.keys()) {
    if (!chainOrder.includes(id)) chainOrder.push(id);
  }

  const batches: SignaturePlan["batches"] = [];
  let batchingAnywhere = false;
  let atomicEverywhere = true;

  for (const chainId of chainOrder) {
    const steps = byChain.get(chainId)!;
    const canBatch = chainHasSendCalls(caps, chainId) && steps.length >= 1;
    // Single-call chains still count as one signature; batching only collapses multi-call.
    const batched = canBatch && steps.length > 1;
    if (batched) batchingAnywhere = true;
    if (batched && !chainHasAtomic(caps, chainId)) atomicEverywhere = false;
    if (!batched) {
      // sequential: one batch entry per step so signatures = remaining.length
      for (const s of steps) {
        batches.push({
          chainId,
          chainLabel: chainId === originChainId ? originLabel : chainId === destChainId ? destLabel : `Chain ${chainId}`,
          stepIds: [s.id],
          batched: false,
        });
      }
    } else {
      batches.push({
        chainId,
        chainLabel: chainId === originChainId ? originLabel : chainId === destChainId ? destLabel : `Chain ${chainId}`,
        stepIds: steps.map((s) => s.id),
        batched: true,
      });
    }
  }

  // If every multi-call chain could batch, signatures = number of chain batches;
  // if none batch, signatures = step count (already one entry per step).
  const signatures = batches.length;
  const batchedCount = batches.filter((b) => b.batched).length;
  const detail =
    signatures === 0
      ? "All steps complete on-chain."
      : batchingAnywhere
        ? `${signatures} signature${signatures === 1 ? "" : "s"} (${batchedCount} EIP-5792 batch${batchedCount === 1 ? "" : "es"}${atomicEverywhere && batchedCount > 0 ? ", atomic" : ""})`
        : `${signatures} signature${signatures === 1 ? "" : "s"} (sequential)`;

  return {
    batching: batchingAnywhere,
    atomic: batchingAnywhere && atomicEverywhere,
    signatures,
    detail,
    batches,
  };
}

export async function readCoreUserExists(
  client: PublicClient,
  user: Address,
): Promise<boolean> {
  try {
    // Precompile takes abi.encode(address) — no function selector.
    const data = await client.call({
      to: CORE_USER_EXISTS,
      data: `0x${user.slice(2).toLowerCase().padStart(64, "0")}` as Hex,
    });
    if (!data.data || data.data === "0x") return false;
    return BigInt(data.data) !== 0n;
  } catch {
    return false;
  }
}

export async function detectCreateProgress(args: {
  origin: PublicClient;
  dest: PublicClient;
  owner: Address;
  tokenId: bigint;
  npm: Address;
  usdc: Address;
  vault: Address;
  factory: Address;
  hedger: Address;
  strategyId: Hex;
  marginRaw: bigint;
}): Promise<CreateProgress> {
  const {
    origin,
    dest,
    owner,
    tokenId,
    npm,
    usdc,
    vault,
    factory,
    hedger,
    strategyId,
    marginRaw,
  } = args;

  const [allowance, code, nftOwner, approved, approvedForAll, strategy, coreExists] =
    await Promise.all([
      dest.readContract({
        address: usdc,
        abi: erc20Abi,
        functionName: "allowance",
        args: [owner, factory],
      }) as Promise<bigint>,
      dest.getBytecode({ address: hedger }),
      origin
        .readContract({
          address: npm,
          abi: npmExtraAbi,
          functionName: "ownerOf",
          args: [tokenId],
        })
        .catch(() => zeroAddress) as Promise<Address>,
      origin
        .readContract({
          address: npm,
          abi: npmExtraAbi,
          functionName: "getApproved",
          args: [tokenId],
        })
        .catch(() => zeroAddress) as Promise<Address>,
      origin
        .readContract({
          address: npm,
          abi: npmExtraAbi,
          functionName: "isApprovedForAll",
          args: [owner, vault],
        })
        .catch(() => false) as Promise<boolean>,
      origin
        .readContract({
          address: vault,
          abi: strategyVaultAbi,
          functionName: "getStrategy",
          args: [strategyId],
        })
        .catch(() => null),
      hedger && hedger !== zeroAddress ? readCoreUserExists(dest, hedger) : Promise.resolve(false),
    ]);

  const createHedger = !!code && code !== "0x";
  const register = !!strategy && Number((strategy as { status: number }).status) !== 0;
  const nftInVault = nftOwner.toLowerCase() === vault.toLowerCase();
  const approveNft =
    register ||
    nftInVault ||
    approved.toLowerCase() === vault.toLowerCase() ||
    approvedForAll;
  const approveUsdc = createHedger || allowance >= marginRaw;

  return {
    approveUsdc,
    createHedger,
    coreUserExists: createHedger ? coreExists : false,
    approveNft,
    register: register || nftInVault,
  };
}

export function progressLabel(id: CreateStepId, progress: CreateProgress): CreateStepStatus {
  if (id === "approve-usdc") return progress.approveUsdc ? "done" : "ready";
  if (id === "create-hedger") return progress.createHedger ? "done" : "ready";
  if (id === "approve-nft") return progress.approveNft ? "done" : "ready";
  if (id === "register") return progress.register ? "done" : "ready";
  return "pending";
}

export function firstIncomplete(progress: CreateProgress): CreateStepId | null {
  if (!progress.approveUsdc) return "approve-usdc";
  if (!progress.createHedger) return "create-hedger";
  if (!progress.approveNft) return "approve-nft";
  if (!progress.register) return "register";
  return null;
}

/** Persist tx hashes across reload so the step tracker can show explorer links. */
const TX_STORAGE_PREFIX = "hh:create-txs:";

export function txStorageKey(strategyId: string): string {
  return `${TX_STORAGE_PREFIX}${strategyId}`;
}

export function loadStoredTxs(strategyId: string | null | undefined): Partial<Record<CreateStepId, Hex>> {
  if (!strategyId || typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(txStorageKey(strategyId));
    if (!raw) return {};
    return JSON.parse(raw) as Partial<Record<CreateStepId, Hex>>;
  } catch {
    return {};
  }
}

export function saveStoredTx(
  strategyId: string | null | undefined,
  stepId: CreateStepId | string,
  hash: Hex,
): void {
  if (!strategyId || typeof window === "undefined") return;
  try {
    const cur = loadStoredTxs(strategyId);
    cur[stepId as CreateStepId] = hash;
    localStorage.setItem(txStorageKey(strategyId), JSON.stringify(cur));
  } catch {
    /* ignore */
  }
}

export async function waitForCoreUser(
  client: PublicClient,
  hedger: Address,
  opts: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<boolean> {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const intervalMs = opts.intervalMs ?? 2_000;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await readCoreUserExists(client, hedger)) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return readCoreUserExists(client, hedger);
}
