import type { NextConfig } from "next";

const isGithubActions = process.env.GITHUB_ACTIONS === 'true';
const isStaticExport = process.env.STATIC_EXPORT === 'true' || isGithubActions;

const nextConfig: NextConfig = {
  ...(isStaticExport ? { output: 'export' } : {}),
  basePath: isStaticExport ? (process.env.BASE_PATH ?? '/yzobooks') : (process.env.BASE_PATH ?? ''),
  // `route.server.ts` files are API routes that need a running server (they
  // read the login cookie). A static export can't serve them, so they only
  // exist in server builds; the app falls back to on-device data without them.
  pageExtensions: isStaticExport ? ['tsx', 'ts', 'jsx', 'js'] : ['server.ts', 'tsx', 'ts', 'jsx', 'js'],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
