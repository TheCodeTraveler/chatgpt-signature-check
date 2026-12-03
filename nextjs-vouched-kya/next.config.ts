import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Do not generate an AGENTS.md file in this folder
  agentRules: false,
};

export default nextConfig;
