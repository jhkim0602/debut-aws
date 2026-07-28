import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/test-utils.ts"],
  format: ["cjs", "esm"],
  dts: true,
  splitting: false,
  clean: true,
  outDir: "dist",
  sourcemap: true,
});
