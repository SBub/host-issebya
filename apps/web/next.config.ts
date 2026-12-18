import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Same Turbopack workspace-root fix as the other apps in this monorepo.
  turbopack: {
    root: path.join(__dirname, "..", ".."),
  },
  transpilePackages: ["unit-names"],
  // The iCal export token is in the /ical/ path and must never reach a log.
  logging: { incomingRequests: { ignore: [/^\/ical\//] } },
};

export default nextConfig;
