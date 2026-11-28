/** RainbowKit imports wagmi's baseAccount connector even when unused; stub it out. */
export function baseAccount(_params) {
  return () => ({
    id: "baseAccount-stub",
    name: "Base Account",
    type: "baseAccount",
    async connect() {
      throw new Error("Base Account connector is disabled in HyperHedge.");
    },
    async disconnect() {},
    async getAccounts() {
      return [];
    },
    async getChainId() {
      return 8453;
    },
    async getProvider() {
      return undefined;
    },
    async isAuthorized() {
      return false;
    },
    onAccountsChanged() {},
    onChainChanged() {},
    onDisconnect() {},
  });
}
export default baseAccount;
