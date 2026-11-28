import { type Address, encodeAbiParameters, getContractAddress, type Hex, keccak256 } from "viem";

/** StrategyIdLib.compute: keccak256(abi.encode(originChainId, vault, tokenId, owner)). */
export function strategyId(
  originChainId: bigint | number,
  vault: Address,
  tokenId: bigint,
  owner: Address,
): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "uint256" }, { type: "address" }],
      [BigInt(originChainId), vault, tokenId, owner],
    ),
  );
}

/** CREATE2 address of a strategy's HyperHedger (salt = strategy id, no constructor arguments). */
export function predictHedger(factory: Address, id: Hex, initCodeHash: Hex): Address {
  return getContractAddress({ opcode: "CREATE2", from: factory, salt: id, bytecodeHash: initCodeHash });
}

export interface HedgeParamsInput {
  hedgeBps: number;
  bandSz: bigint;
  cooldown: number;
  maxSlipBps: number;
  maxLevX100: number;
  closeOnPause: boolean;
}

export interface HedgerParamsInput {
  maxLevX100: number;
  maxSlipBps: number;
  divergenceBps: number;
  maxOrdersPerHour: number;
  inflightTtl: number;
}

export const DEFAULT_HEDGE_PARAMS: HedgeParamsInput = {
  hedgeBps: 6500,
  bandSz: 1_000_000n,
  cooldown: 60,
  maxSlipBps: 50,
  maxLevX100: 300,
  closeOnPause: false,
};

export const DEFAULT_HEDGER_PARAMS: HedgerParamsInput = {
  maxLevX100: 300,
  maxSlipBps: 50,
  divergenceBps: 75,
  maxOrdersPerHour: 30,
  inflightTtl: 10,
};

/** Contract-side bounds (StrategyVault and HedgeEngine). */
export const PARAM_BOUNDS = {
  hedgeBps: [0, 10_000],
  cooldown: [10, 86_400],
  maxSlipBps: [5, 300],
  maxLevX100: [100, 500],
  inflightTtl: [5, 120],
} as const;
