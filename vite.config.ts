import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Vite configuration combining React SWC/Babel + Tailwind CSS v4 plugin
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // Allows clean imports like `@shared/types` if desired
      "@shared": "/amplify/functions/shared",
    },
  },
  server: {
    port: 5173,
    open: true,
  },
});