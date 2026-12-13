import { validateApiOrigin } from "./src/lib/envValidation.mjs";

export default function nextConfig(phase) {
  const production = phase !== "phase-development-server";
  validateApiOrigin(process.env.NEXT_PUBLIC_API_URL, production);
  return {
    experimental: { useTypeScriptCli: false },
    distDir: process.env.CHAT_E2E_DIR
      ? process.env.NEXT_PUBLIC_REALTIME_TRANSPORT === "http"
        ? ".next-e2e-http"
        : ".next-e2e"
      : ".next",
    devIndicators: false,
    poweredByHeader: false,
    async headers() {
      return [
        {
          source: "/:path*",
          headers: [
            ...(production
              ? [
                  {
                    key: "Strict-Transport-Security",
                    value: "max-age=31536000; includeSubDomains",
                  },
                ]
              : []),
            { key: "X-Content-Type-Options", value: "nosniff" },
            {
              key: "Referrer-Policy",
              value: "strict-origin-when-cross-origin",
            },
            { key: "X-Frame-Options", value: "DENY" },
            {
              key: "Permissions-Policy",
              value: "camera=(self), microphone=(self), geolocation=()",
            },
            {
              key: "Content-Security-Policy",
              value:
                "base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
            },
          ],
        },
      ];
    },
  };
}
