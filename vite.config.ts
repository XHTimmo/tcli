import { viteStaticCopy } from "vite-plugin-static-copy";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [viteStaticCopy({ targets: ["cmaps", "standard_fonts", "wasm", "iccs"].map(dir => ({
    src: `node_modules/pdfjs-dist/${dir}`, dest: "pdf-assets", rename: { stripBase: 2 },
  })) })],
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { target: "es2022", sourcemap: false },
});
