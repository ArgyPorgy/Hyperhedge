#!/usr/bin/env node
// Extracts ABIs from Foundry artifacts (contracts/out) into typed `as const` modules.
// Run after `forge build`: `pnpm abis`.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const out = join(root, "contracts/out");
const dest = join(root, "packages/shared/src/abis");

const contracts = [
  ["HedgeReactive.sol", "HedgeReactive", "hedgeReactiveAbi"],
  ["StrategyVault.sol", "StrategyVault", "strategyVaultAbi"],
  ["HedgerFactory.sol", "HedgerFactory", "hedgerFactoryAbi"],
  ["HyperHedger.sol", "HyperHedger", "hyperHedgerAbi"],
  ["MirrorHedgerFactory.sol", "MirrorHedgerFactory", "mirrorHedgerFactoryAbi"],
  ["PingReactive.sol", "PingReactive", "pingReactiveAbi"],
  ["PingReceiver.sol", "PingReceiver", "pingReceiverAbi"],
  ["IUniswapV3.sol", "INonfungiblePositionManager", "positionManagerAbi"],
  ["IUniswapV3.sol", "IUniswapV3Pool", "uniswapV3PoolAbi"],
  ["IERC20.sol", "IERC20", "erc20Abi"],
];

mkdirSync(dest, { recursive: true });
const index = [];
for (const [file, name, exportName] of contracts) {
  const artifact = JSON.parse(readFileSync(join(out, file, `${name}.json`), "utf8"));
  const body = `// Generated from contracts/out/${file}/${name}.json by scripts/gen-abis.mjs. Do not edit.\nexport const ${exportName} = ${JSON.stringify(artifact.abi, null, 2)} as const;\n`;
  writeFileSync(join(dest, `${exportName}.ts`), body);
  index.push(`export { ${exportName} } from "./${exportName}";`);
}
index.push(`export { reactiveSystemAbi, callbackProxyAbi } from "./system";`);
writeFileSync(join(dest, "index.ts"), `${index.join("\n")}\n`);
console.log(`wrote ${contracts.length} ABIs to ${dest}`);

// Deployment records (zero address = not deployed yet).
const records = {};
for (const name of ["mainnet", "mirror"]) {
  records[name] = JSON.parse(readFileSync(join(root, `contracts/deployments/${name}.json`), "utf8"));
}
writeFileSync(
  join(root, "packages/shared/src/deployments.generated.ts"),
  `// Generated from contracts/deployments/*.json by scripts/gen-abis.mjs. Do not edit.\nexport const DEPLOYMENTS = ${JSON.stringify(records, null, 2)} as const;\n`,
);
console.log("wrote deployments.generated.ts");
