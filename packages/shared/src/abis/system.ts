// Subsets of the Reactive Network system contract (0x8888...8888) and destination callback proxies, taken from
// Reactive-Network/system-smart-contracts src/omni (SystemContract.sol, CallbackProxy.sol, AbstractProxiedPayableBridge.sol).

export const reactiveSystemAbi = [
  {
    type: "event",
    name: "CallbackPosted",
    inputs: [
      { name: "blockNumber_", type: "uint256", indexed: true },
      { name: "reactiveContract_", type: "address", indexed: true },
      { name: "rvmTxHash_", type: "uint256", indexed: true },
      { name: "callbackIx_", type: "uint256", indexed: false },
      { name: "destChainId_", type: "uint256", indexed: false },
      { name: "destTxHash_", type: "uint256", indexed: false },
      { name: "err", type: "bytes", indexed: false },
    ],
  },
  {
    type: "event",
    name: "CallbackRequest",
    inputs: [
      { name: "chainId_", type: "uint256", indexed: true },
      { name: "sender_", type: "address", indexed: true },
      { name: "recipient_", type: "address", indexed: true },
      { name: "version_", type: "uint8", indexed: false },
      { name: "configuration_", type: "bytes", indexed: false },
    ],
  },
  {
    type: "event",
    name: "ReactiveContractReverted",
    inputs: [
      { name: "reactive_", type: "address", indexed: true },
      {
        name: "log_",
        type: "tuple",
        indexed: false,
        components: [
          { name: "chainId", type: "uint256" },
          { name: "contractAddress", type: "address" },
          { name: "topic0", type: "uint256" },
          { name: "topic1", type: "uint256" },
          { name: "topic2", type: "uint256" },
          { name: "topic3", type: "uint256" },
          { name: "data", type: "bytes" },
          { name: "blockNumber", type: "uint256" },
          { name: "opCode", type: "uint256" },
          { name: "blockHash", type: "uint256" },
          { name: "txHash", type: "uint256" },
          { name: "logIndex", type: "uint256" },
        ],
      },
      { name: "error_", type: "bytes", indexed: false },
    ],
  },
  {
    type: "event",
    name: "BlacklistContract",
    inputs: [{ name: "callback_", type: "address", indexed: true }],
  },
  {
    type: "event",
    name: "WhitelistContract",
    inputs: [{ name: "callback_", type: "address", indexed: true }],
  },
  {
    type: "function",
    name: "getCallbacks",
    stateMutability: "view",
    inputs: [{ name: "rvmTxHash_", type: "uint256" }],
    outputs: [
      {
        name: "callbacks_",
        type: "tuple[]",
        components: [
          { name: "block_number", type: "uint256" },
          { name: "rvm_id", type: "address" },
          { name: "callback_ix", type: "uint256" },
          { name: "dest_chain_id", type: "uint256" },
          { name: "dest_txhash", type: "uint256" },
          { name: "err", type: "bytes" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "debt",
    stateMutability: "view",
    inputs: [{ name: "contract_", type: "address" }],
    outputs: [{ name: "debt_", type: "uint256" }],
  },
  {
    type: "function",
    name: "reserves",
    stateMutability: "view",
    inputs: [{ name: "contract_", type: "address" }],
    outputs: [{ name: "reserves_", type: "uint256" }],
  },
  {
    type: "function",
    name: "depositTo",
    stateMutability: "payable",
    inputs: [{ name: "contract_", type: "address" }],
    outputs: [],
  },
] as const;

export const callbackProxyAbi = [
  {
    type: "event",
    name: "CallbackFailure",
    inputs: [
      { name: "target_", type: "address", indexed: true },
      { name: "payload_", type: "bytes", indexed: false },
    ],
  },
  {
    type: "function",
    name: "debt",
    stateMutability: "view",
    inputs: [{ name: "contract_", type: "address" }],
    outputs: [{ name: "debt_", type: "uint256" }],
  },
  {
    type: "function",
    name: "reserves",
    stateMutability: "view",
    inputs: [{ name: "contract_", type: "address" }],
    outputs: [{ name: "reserves_", type: "uint256" }],
  },
  {
    type: "function",
    name: "depositTo",
    stateMutability: "payable",
    inputs: [{ name: "contract_", type: "address" }],
    outputs: [],
  },
] as const;
