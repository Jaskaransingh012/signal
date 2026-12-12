export function validateApiOrigin(value, production) {
  if (value === "same-origin") return "";
  if (!value) {
    if (!production) return "http://127.0.0.1:8000";
    throw new Error("NEXT_PUBLIC_API_URL is required for a production build");
  }
  const url = new URL(value);
  const host = url.hostname.replace(/\.$/, "");
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !["http:", "https:"].includes(url.protocol) ||
    (production &&
      (url.protocol !== "https:" ||
        host === "localhost" ||
        host.endsWith(".localhost") ||
        host.startsWith("127.") ||
        host === "0.0.0.0" ||
        host === "[::1]"))
  )
    throw new Error(
      "NEXT_PUBLIC_API_URL must be a public HTTPS origin in production",
    );
  return url.origin;
}
