#!/usr/bin/env node
/**
 * Bundle Anti-Fugato's MCP server & parent-bridge into zero-dependency Node ESM
 * artifacts under server/dist/ so `agy plugin install https://github.com/...`
 * works out of the box without requiring users to run `npm install`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, "dist");
fs.mkdirSync(distDir, { recursive: true });

const ESM_SHIM_BANNER =
  'import { createRequire as __afCreateRequire } from "node:module"; const require = __afCreateRequire(import.meta.url);';

async function bundleEntry(entryFile, outFile) {
  const src = path.join(__dirname, entryFile);
  const dst = path.join(distDir, outFile);
  await build({
    entryPoints: [src],
    outfile: dst,
    bundle: true,
    // Keep Fugato modules beside dist, including the directory-listing worker
    // which starts a second instance of its own file via import.meta.url.
    external: ["../fugato/*"],
    platform: "node",
    target: "node18",
    format: "esm",
    minify: false,
    legalComments: "inline",
    banner: { js: ESM_SHIM_BANNER }
  });
  fs.chmodSync(dst, 0o755);
  const size = fs.statSync(dst).size;
  console.log(`Built ${dst} (${size} bytes)`);
}

await bundleEntry("index.mjs", "index.mjs");
await bundleEntry("parent-bridge-mcp.mjs", "parent-bridge-mcp.mjs");
