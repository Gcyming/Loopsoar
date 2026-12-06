import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    // tsc 声明产物走 dist/（tsconfig.outDir），web 资产隔离到 dist/web。
    outDir: "dist/web",
    emptyOutDir: true,
  },
});
