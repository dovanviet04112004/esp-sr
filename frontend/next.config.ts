import createNextIntlPlugin from "next-intl/plugin";
import type { NextConfig } from "next";

// A page's policy carries a fresh nonce from proxy.ts; the service worker runs no inline script and needs none.
const kWorkerPolicy = "default-src 'self'; object-src 'none'; base-uri 'self'";

const config: NextConfig = {
  output: "standalone",
  reactStrictMode: true,
  poweredByHeader: false,
  // Dev writes AGENTS.md and CLAUDE.md beside this file, and neither path is in the plan's tree.
  agentRules: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // The recording page asks for the microphone (KEHOACH 10.7).
          { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=(), usb=()" },
        ],
      },
      { source: "/sw.js", headers: [{ key: "Content-Security-Policy", value: kWorkerPolicy }] },
    ];
  },
};

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

export default withNextIntl(config);
