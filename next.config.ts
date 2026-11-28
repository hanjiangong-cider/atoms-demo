import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ["typescript"],
  env: {
    NEXT_PUBLIC_VERCEL_URL: process.env.VERCEL_URL || "",
  },
};

export default nextConfig;
