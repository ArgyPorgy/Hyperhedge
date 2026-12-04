import {
  type HedgeAsset,
  type HedgeAssetId,
  assetForPair,
  assetLive,
  pairMatchesVaultOrder,
} from "@hyperhedge/shared";
import { getAddress, type Address, zeroAddress } from "viem";
import { ASSETS, CFG } from "./env";

export const UNI_FACTORY = "0x33128a8fC17869897dcE68Ed026d694621f6FDfD" as Address;
export const FEE_TIERS = [100, 500, 3000, 10_000] as const;
export type FeeTier = (typeof FEE_TIERS)[number];

export const FEE_LABEL: Record<number, string> = {
  100: "0.01%",
  500: "0.05%",
  3000: "0.3%",
  10_000: "1%",
};

export const TICK_SPACING: Record<number, number> = {
  100: 1,
  500: 10,
  3000: 60,
  10_000: 200,
};

/** Extra Base tokens with an HL perp that are not (yet) a first-class asset row. */
const EXTRA_HL_PERPS: Record<string, string> = {
  "0x2ae3f1ec7f1f5012cfeab0185bfc7aa3cf0dec22": "ETH", // cbETH
  "0xc1cba3fcea344f92d9239c64566d9635d1b0e1f6": "ETH", // wstETH
  "0xb6fe221fe9eef5aba221c348ba20a1bf5e73624c": "ETH", // rETH
};

const STABLES = new Set(
  [
    CFG.quoteToken,
    "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca", // USDbC
    "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2", // USDT
    "0x50c5725949a6f0c72e6c4a641f24049a917db0cb", // DAI
  ].map((a) => a.toLowerCase()),
);

export type HedgeStatus =
  | { kind: "hedgeable"; assetId: HedgeAssetId }
  | { kind: "launching"; assetId: HedgeAssetId; reason: string; detail: string }
  | { kind: "needs_vault"; reason: string; detail: string }
  | { kind: "no_perp"; reason: string };

export type PoolInfo = {
  address: Address;
  token0: Address;
  token1: Address;
  symbol0: string;
  symbol1: string;
  fee: number;
  tvlUsd: number | null;
  volume24h: number | null;
  priceUsd: number | null;
  logo0?: string;
  logo1?: string;
  hedge: HedgeStatus;
  assetId?: HedgeAssetId;
  source: "gecko" | "dexscreener" | "onchain";
};

function hlCoin(addr: string): string | null {
  const lower = addr.toLowerCase();
  for (const asset of ASSETS) {
    if (asset.hedgeToken.toLowerCase() === lower) return asset.perp;
  }
  return EXTRA_HL_PERPS[lower] ?? null;
}

function isStable(addr: string): boolean {
  return STABLES.has(addr.toLowerCase());
}

/**
 * Classify a Uni v3 pair against the per-asset config.
 * Live assets with vault+factory and correct token0/token1 order are hedgeable.
 * Configured assets with unset vault are "launching".
 */
export function classifyHedge(token0: Address, token1: Address, assets: HedgeAsset[] = ASSETS): HedgeStatus {
  const matched = assetForPair(assets, token0, token1);
  if (matched) {
    if (assetLive(matched)) {
      if (pairMatchesVaultOrder(matched, token0, token1)) {
        return { kind: "hedgeable", assetId: matched.id };
      }
      // Vault is live but Uniswap token order doesn't match hedgeToken=token0.
      return {
        kind: "needs_vault",
        reason: "Needs a vault for this pair",
        detail: `${matched.label}/USDC pool has reversed token order vs the vault (hedge must be token0).`,
      };
    }
    return {
      kind: "launching",
      assetId: matched.id,
      reason: "Launching",
      detail: `${matched.perp} vault + hedger deploying on mainnet. Addresses drop into config when ready.`,
    };
  }

  const coin0 = hlCoin(token0);
  const coin1 = hlCoin(token1);
  const stable0 = isStable(token0);
  const stable1 = isStable(token1);

  if ((coin0 && stable1) || (coin1 && stable0)) {
    const coin = coin0 ?? coin1!;
    return {
      kind: "needs_vault",
      reason: "Needs a vault for this pair",
      detail: `Coming next: vault + hedger for ${coin}. No Reactive change beyond initVaults.`,
    };
  }

  if (coin0 && coin1) {
    return {
      kind: "needs_vault",
      reason: "Needs a vault for this pair",
      detail: "Coming next: new vault + hedger deployment.",
    };
  }

  return { kind: "no_perp", reason: "No Hyperliquid perp" };
}

export function isHedgeable(p: Pick<PoolInfo, "hedge">): boolean {
  return p.hedge.kind === "hedgeable";
}

export function assetById(id: HedgeAssetId | undefined | null, assets: HedgeAsset[] = ASSETS): HedgeAsset | null {
  if (!id) return null;
  return assets.find((a) => a.id === id) ?? null;
}

function feeFromName(name: string | null | undefined): number | null {
  if (!name) return null;
  const m = name.match(/([\d.]+)\s*%/);
  if (!m) return null;
  const pct = Number(m[1]);
  if (pct === 0.01) return 100;
  if (pct === 0.05) return 500;
  if (pct === 0.3 || pct === 0.3) return 3000;
  if (pct === 1 || pct === 1.0) return 10_000;
  // Uniswap fee is hundredths of a bip: 0.3% = 3000
  const bps = Math.round(pct * 10_000);
  if (FEE_TIERS.includes(bps as FeeTier)) return bps;
  return null;
}

function safeAddr(v: string | undefined | null): Address | null {
  if (!v) return null;
  try {
    return getAddress(v.toLowerCase() as Address);
  } catch {
    return null;
  }
}

type GeckoPool = {
  id: string;
  attributes: {
    address: string;
    name: string;
    reserve_in_usd?: string;
    base_token_price_usd?: string;
    quote_token_price_usd?: string;
    volume_usd?: { h24?: string };
  };
  relationships?: {
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
  };
};

type GeckoToken = {
  id: string;
  attributes: {
    address: string;
    symbol: string;
    name: string;
    image_url?: string;
    decimals?: number;
  };
};

async function fetchGeckoPage(page: number): Promise<{ pools: PoolInfo[]; ok: boolean }> {
  const url = `https://api.geckoterminal.com/api/v2/networks/base/dexes/uniswap-v3-base/pools?page=${page}&include=base_token%2Cquote_token`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) return { pools: [], ok: false };
  const json = (await res.json()) as {
    data?: GeckoPool[];
    included?: GeckoToken[];
  };
  const tokens = new Map<string, GeckoToken>();
  for (const t of json.included ?? []) {
    if (t.id) tokens.set(t.id, t);
  }
  const pools: PoolInfo[] = [];
  for (const row of json.data ?? []) {
    const addr = safeAddr(row.attributes.address);
    if (!addr) continue;
    const baseId = row.relationships?.base_token?.data?.id;
    const quoteId = row.relationships?.quote_token?.data?.id;
    const base = baseId ? tokens.get(baseId) : undefined;
    const quote = quoteId ? tokens.get(quoteId) : undefined;
    const a0 = safeAddr(base?.attributes.address);
    const a1 = safeAddr(quote?.attributes.address);
    if (!a0 || !a1) continue;
    // Gecko "base/quote" is not Uniswap token0/token1 order. Sort by address like the factory.
    const [token0, token1, symbol0, symbol1, logo0, logo1] =
      a0.toLowerCase() < a1.toLowerCase()
        ? [a0, a1, base!.attributes.symbol, quote!.attributes.symbol, base?.attributes.image_url, quote?.attributes.image_url]
        : [a1, a0, quote!.attributes.symbol, base!.attributes.symbol, quote?.attributes.image_url, base?.attributes.image_url];
    const fee = feeFromName(row.attributes.name) ?? 500;
    const tvl = Number(row.attributes.reserve_in_usd);
    const vol = Number(row.attributes.volume_usd?.h24);
    // Price of the volatile side in USD when one side is stable.
    let priceUsd: number | null = null;
    if (isStable(token1)) {
      const px = token0.toLowerCase() === a0.toLowerCase() ? row.attributes.base_token_price_usd : row.attributes.quote_token_price_usd;
      priceUsd = px != null ? Number(px) : null;
    } else if (isStable(token0)) {
      const px = token1.toLowerCase() === a0.toLowerCase() ? row.attributes.base_token_price_usd : row.attributes.quote_token_price_usd;
      priceUsd = px != null ? Number(px) : null;
    }
    const hedge = classifyHedge(token0, token1);
    pools.push({
      address: addr,
      token0,
      token1,
      symbol0,
      symbol1,
      fee,
      tvlUsd: Number.isFinite(tvl) ? tvl : null,
      volume24h: Number.isFinite(vol) ? vol : null,
      priceUsd: priceUsd != null && Number.isFinite(priceUsd) ? priceUsd : null,
      logo0,
      logo1,
      hedge,
      assetId: hedge.kind === "hedgeable" || hedge.kind === "launching" ? hedge.assetId : undefined,
      source: "gecko",
    });
  }
  return { pools, ok: true };
}

async function fetchDexScreenerWeth(): Promise<PoolInfo[]> {
  const url = `https://api.dexscreener.com/token-pairs/v1/base/${CFG.hedgeToken}`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const pairs = (await res.json()) as Array<{
    chainId: string;
    dexId: string;
    labels?: string[];
    pairAddress: string;
    baseToken: { address: string; symbol: string };
    quoteToken: { address: string; symbol: string };
    priceUsd?: string;
    liquidity?: { usd?: number };
    volume?: { h24?: number };
    info?: { imageUrl?: string };
  }>;
  const out: PoolInfo[] = [];
  for (const p of pairs) {
    if (p.chainId !== "base" || p.dexId !== "uniswap") continue;
    if (!(p.labels ?? []).includes("v3")) continue;
    const a0 = safeAddr(p.baseToken.address);
    const a1 = safeAddr(p.quoteToken.address);
    const addr = safeAddr(p.pairAddress);
    if (!a0 || !a1 || !addr) continue;
    const [token0, token1, symbol0, symbol1] =
      a0.toLowerCase() < a1.toLowerCase()
        ? [a0, a1, p.baseToken.symbol, p.quoteToken.symbol]
        : [a1, a0, p.quoteToken.symbol, p.baseToken.symbol];
    // DexScreener doesn't always expose fee; infer from known WETH/USDC pools or leave 0 and fill later.
    let fee = 0;
    const known: Record<string, number> = {
      "0xd0b53d9277642d899df5c87a3966a349a798f224": 500,
      "0x6c561b446416e1a00e8e93e221854d6ea4171372": 3000,
      "0xb4cb800910b228ed3d0834cf79d697127bbb00e5": 100,
      "0x0b1c2dcbbfa744ebd3fc17ff1a96a1e1eb4b2d69": 10_000,
    };
    fee = known[addr.toLowerCase()] ?? 0;
    const hedge = classifyHedge(token0, token1);
    out.push({
      address: addr,
      token0,
      token1,
      symbol0,
      symbol1,
      fee,
      tvlUsd: p.liquidity?.usd ?? null,
      volume24h: p.volume?.h24 ?? null,
      priceUsd: p.priceUsd != null ? Number(p.priceUsd) : null,
      logo0: p.info?.imageUrl,
      hedge,
      assetId: hedge.kind === "hedgeable" || hedge.kind === "launching" ? hedge.assetId : undefined,
      source: "dexscreener",
    });
  }
  return out;
}

/** Curated WETH/USDC fee-tier discovery via factory.getPool when APIs fail. */
export async function fetchOnchainWethUsdc(
  read: (fee: number) => Promise<Address>,
): Promise<PoolInfo[]> {
  const out: PoolInfo[] = [];
  for (const fee of FEE_TIERS) {
    try {
      const pool = await read(fee);
      if (!pool || pool === zeroAddress) continue;
      out.push({
        address: getAddress(pool),
        token0: CFG.hedgeToken,
        token1: CFG.quoteToken,
        symbol0: "WETH",
        symbol1: "USDC",
        fee,
        tvlUsd: null,
        volume24h: null,
        priceUsd: null,
        hedge: classifyHedge(CFG.hedgeToken, CFG.quoteToken),
        assetId: "ETH",
        source: "onchain",
      });
    } catch {
      /* skip */
    }
  }
  return out;
}

function mergePools(lists: PoolInfo[][]): PoolInfo[] {
  const by = new Map<string, PoolInfo>();
  for (const list of lists) {
    for (const p of list) {
      const key = p.address.toLowerCase();
      const prev = by.get(key);
      if (!prev) {
        by.set(key, p);
        continue;
      }
      const hedge = classifyHedge(p.token0, p.token1);
      by.set(key, {
        ...prev,
        ...p,
        fee: p.fee || prev.fee,
        tvlUsd: p.tvlUsd ?? prev.tvlUsd,
        volume24h: p.volume24h ?? prev.volume24h,
        priceUsd: p.priceUsd ?? prev.priceUsd,
        logo0: p.logo0 ?? prev.logo0,
        logo1: p.logo1 ?? prev.logo1,
        hedge,
        assetId: hedge.kind === "hedgeable" || hedge.kind === "launching" ? hedge.assetId : undefined,
      });
    }
  }
  return [...by.values()].sort((a, b) => (b.tvlUsd ?? 0) - (a.tvlUsd ?? 0));
}

/** Live Uniswap v3 Base pools: GeckoTerminal first, DexScreener + on-chain WETH/USDC as fallback. */
export async function fetchBaseUniV3Pools(opts?: {
  onchain?: () => Promise<PoolInfo[]>;
}): Promise<PoolInfo[]> {
  const pages = await Promise.all([1, 2, 3].map((p) => fetchGeckoPage(p)));
  const geckoOk = pages.some((p) => p.ok);
  const gecko = pages.flatMap((p) => p.pools);
  const dex = await fetchDexScreenerWeth().catch(() => [] as PoolInfo[]);
  const onchain = !geckoOk || gecko.length === 0 ? ((await opts?.onchain?.()) ?? []) : [];
  // Always ensure known WETH/USDC tiers appear even if APIs are thin.
  const ensured = onchain.length ? onchain : await (opts?.onchain?.() ?? Promise.resolve([]));
  return mergePools([gecko, dex, ensured]);
}

export function tokenLogo(address: Address, fallback?: string): string {
  if (fallback) return fallback;
  return `https://cdn.dexscreener.com/token-images/base/${address}`;
}

export function fmtCompactUsd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}
