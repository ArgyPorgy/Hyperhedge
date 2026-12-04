import { getAddress, zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import {
  type CreateProgress,
  type EncodedCall,
  encodeCreateCalls,
  factoryCreateIncludesDeposit,
  firstIncomplete,
  planSignatures,
  remainingCalls,
  vaultAcceptsTransferWithData,
} from "./create-strategy";

const WETH = getAddress("0x4200000000000000000000000000000000000006");
const USDC = getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913");
const VAULT = getAddress("0x1111111111111111111111111111111111111111");
const FACTORY = getAddress("0x2222222222222222222222222222222222222222");
const NPM = getAddress("0x03a520b32C04a74912ba73fD8D10c6E50Cd2a430");
const OWNER = getAddress("0x3333333333333333333333333333333333333333");

const asset = {
  id: "ETH" as const,
  label: "WETH",
  perp: "ETH",
  perpAssetId: 1,
  hedgeToken: WETH,
  quoteToken: USDC,
  vault: VAULT,
  hedgerFactory: FACTORY,
  hedgerInitCodeHash: ("0x" + "11".repeat(32)) as `0x${string}`,
  reactive: zeroAddress,
};

const empty: CreateProgress = {
  approveUsdc: false,
  createHedger: false,
  coreUserExists: false,
  approveNft: false,
  register: false,
};

function calls(): EncodedCall[] {
  return encodeCreateCalls({
    originChainId: 8453,
    destChainId: 999,
    originLabel: "Base",
    destLabel: "HyperEVM",
    npm: NPM,
    usdc: USDC,
    asset,
    owner: OWNER,
    tokenId: 42n,
    marginRaw: 25_000_000n,
    hedge: {
      hedgeBps: 6500,
      bandSz: 750_000n,
      cooldown: 60,
      maxSlipBps: 50,
      maxLevX100: 300,
      closeOnPause: false,
    },
  });
}

describe("create-strategy contract facts", () => {
  it("vault does not accept transfer-with-data registration", () => {
    expect(vaultAcceptsTransferWithData()).toBe(false);
  });

  it("factory create includes deposit", () => {
    expect(factoryCreateIncludesDeposit()).toBe(true);
  });
});

describe("encodeCreateCalls", () => {
  it("orders HyperEVM before Base", () => {
    const ids = calls().map((c) => c.id);
    expect(ids).toEqual(["approve-usdc", "create-hedger", "approve-nft", "register"]);
    expect(calls()[0]!.chainId).toBe(999);
    expect(calls()[2]!.chainId).toBe(8453);
  });
});

describe("planSignatures", () => {
  it("counts 4 sequential signatures without EIP-5792", () => {
    const plan = planSignatures(empty, calls(), undefined, 8453, 999, "Base", "HyperEVM");
    expect(plan.signatures).toBe(4);
    expect(plan.batching).toBe(false);
    expect(plan.detail).toMatch(/sequential/i);
  });

  it("counts 2 batched signatures when both chains support sendCalls", () => {
    const caps = {
      8453: { atomic: { status: "supported" } },
      999: { atomic: { status: "supported" } },
    };
    const plan = planSignatures(empty, calls(), caps, 8453, 999, "Base", "HyperEVM");
    expect(plan.signatures).toBe(2);
    expect(plan.batching).toBe(true);
    expect(plan.atomic).toBe(true);
    expect(plan.batches.map((b) => b.chainId)).toEqual([999, 8453]);
  });

  it("counts 2 when sendCalls exists but atomic unsupported", () => {
    const caps = {
      8453: { atomic: { status: "unsupported" } },
      999: { atomic: { status: "unsupported" } },
    };
    const plan = planSignatures(empty, calls(), caps, 8453, 999, "Base", "HyperEVM");
    expect(plan.signatures).toBe(2);
    expect(plan.batching).toBe(true);
    expect(plan.atomic).toBe(false);
  });

  it("skips completed HyperEVM steps when resuming", () => {
    const progress: CreateProgress = {
      ...empty,
      approveUsdc: true,
      createHedger: true,
      coreUserExists: true,
    };
    const caps = {
      8453: { atomic: { status: "supported" } },
      999: { atomic: { status: "supported" } },
    };
    const plan = planSignatures(progress, calls(), caps, 8453, 999, "Base", "HyperEVM");
    expect(plan.signatures).toBe(1);
    expect(plan.batches[0]!.chainId).toBe(8453);
    expect(plan.batches[0]!.stepIds).toEqual(["approve-nft", "register"]);
  });

  it("reports 0 when everything is done", () => {
    const progress: CreateProgress = {
      approveUsdc: true,
      createHedger: true,
      coreUserExists: true,
      approveNft: true,
      register: true,
    };
    const plan = planSignatures(progress, calls(), undefined, 8453, 999, "Base", "HyperEVM");
    expect(plan.signatures).toBe(0);
    expect(remainingCalls(calls(), progress)).toEqual([]);
    expect(firstIncomplete(progress)).toBeNull();
  });

  it("points resume at first incomplete step", () => {
    expect(firstIncomplete(empty)).toBe("approve-usdc");
    expect(firstIncomplete({ ...empty, approveUsdc: true })).toBe("create-hedger");
    expect(
      firstIncomplete({
        ...empty,
        approveUsdc: true,
        createHedger: true,
        coreUserExists: true,
        approveNft: true,
      }),
    ).toBe("register");
  });
});
