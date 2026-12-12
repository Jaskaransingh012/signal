import type { Config } from "tailwindcss";
export default {
  content: ["./src/**/*.{js,ts,jsx,tsx}"],
  theme: { extend: { colors: { signal: "#2C6BED" } } },
  plugins: [],
} satisfies Config;
