import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "/dashboard/",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist/dashboard",
    // The CSP has no data: in font-src, so fonts must stay files.
    assetsInlineLimit: 0,
  },
});
