/** Stub for optional WalletConnect / Coinbase x402 peers that are never called at runtime. */
const noop = (..._args) => undefined;
const Stub = function Stub() {
  return new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === "then") return undefined;
        if (typeof prop === "symbol") return undefined;
        return noop;
      },
    },
  );
};
Stub.prototype = Stub.prototype || {};

const named = new Proxy(
  { __esModule: true, default: Stub },
  {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === "then") return undefined;
      if (typeof prop === "symbol") return undefined;
      return typeof prop === "string" && /^[A-Z]/.test(prop) ? Stub : noop;
    },
  },
);

export default named;
export const ExactSvmScheme = Stub;
export const ExactEvmScheme = Stub;
export const registerExactSvmScheme = noop;
export const registerExactEvmScheme = noop;
export const toClientEvmSigner = noop;
export const toClientSvmSigner = noop;
export const createX402Client = noop;
export const x402Client = Stub;
export const X402Client = Stub;
export const baseAccount = noop;
export const createConnector = noop;
