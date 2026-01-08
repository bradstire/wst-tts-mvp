import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: {
    // Explicitly pin root to this project to avoid lockfile auto-detection issues
    root: __dirname,
  },
};

export default nextConfig;
