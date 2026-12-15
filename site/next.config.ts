import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A static site: every number comes from src/data/campaigns at build time.
  output: "export",
  experimental: { cpus: 4 },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
