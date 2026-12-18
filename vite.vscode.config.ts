import { defineConfig } from "vite";

// The town's page for the VS Code extension (`npm run build:vscode`), built
// into vscode/media. A webview loads its files from another origin than the
// page, and a canvas that has drawn a picture from another origin can no
// longer be read; so every picture and font is put inside the page's own
// files as data, and the script is one file.
export default defineConfig({
  base: "./",
  build: {
    outDir: "vscode/media",
    emptyOutDir: true,
    assetsInlineLimit: 100_000_000,
    rollupOptions: {
      input: "vscode.html",
      output: { inlineDynamicImports: true },
    },
  },
});
