import type { NextConfig } from "next";

const isGithubActions = process.env.GITHUB_ACTIONS === 'true';
const isStaticExport = process.env.STATIC_EXPORT === 'true' || isGithubActions;

const basePath = isStaticExport ? (process.env.BASE_PATH ?? '/yzobooks') : (process.env.BASE_PATH ?? '');

const nextConfig: NextConfig = {
  ...(isStaticExport ? { output: 'export' } : {}),
  basePath,
  // Client code that loads files from public/ itself (the barcode decoder's
  // .wasm) needs the prefix too.
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
  // `route.server.ts` files are API routes that need a running server (they
  // read the login cookie). A static export can't serve them, so they only
  // exist in server builds; the app falls back to on-device data without them.
  pageExtensions: isStaticExport ? ['tsx', 'ts', 'jsx', 'js'] : ['server.ts', 'tsx', 'ts', 'jsx', 'js'],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
