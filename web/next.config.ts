import type { NextConfig } from "next";
import path from "node:path";
import { fileURLToPath } from "node:url";

// webpack types without a direct webpack dependency (Next bundles its own copy).
type Configuration = Parameters<NonNullable<NextConfig["webpack"]>>[0];

const root = path.dirname(fileURLToPath(import.meta.url));
const empty = path.join(root, "src/lib/empty-module.js");
const baseAccountStub = path.join(root, "src/lib/base-account-stub.js");

const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ["@hyperhedge/shared"],
  webpack: (cfg: Configuration, { webpack }) => {
    cfg.externals = cfg.externals || [];
    if (Array.isArray(cfg.externals)) {
      cfg.externals.push("pino-pretty", "lokijs", "encoding");
    }
    cfg.resolve = cfg.resolve || {};
    cfg.resolve.alias = {
      ...(cfg.resolve.alias as Record<string, string>),
      "@x402/evm$": empty,
      "@x402/svm$": empty,
      "@x402/core$": empty,
      "@x402/evm/exact/client$": empty,
      "@x402/evm/upto/client$": empty,
      "@x402/svm/exact/client$": empty,
      "@x402/core/client$": empty,
      "@react-native-async-storage/async-storage$": empty,
    };
    cfg.plugins = cfg.plugins || [];
    cfg.plugins.push(
      new webpack.NormalModuleReplacementPlugin(/^@x402(\/.*)?$/, empty),
      new webpack.NormalModuleReplacementPlugin(/[\\/]baseAccount\.js$/, baseAccountStub),
    );
    return cfg;
  },
};

export default config;
