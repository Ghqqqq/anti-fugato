#!/usr/bin/env node
// Builds server/dist/live-app.html: one self-contained HTML file (inline CSS
// and JS, no external requests) served as the Codex Live MCP App resource.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, "../dist");
const outPath = path.join(outDir, "live-app.html");
const { version } = JSON.parse(fs.readFileSync(path.resolve(here, "../../package.json"), "utf8"));

const result = await esbuild.build({
  entryPoints: [path.join(here, "src/main.tsx")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  jsx: "automatic",
  jsxImportSource: "preact",
  minify: true,
  legalComments: "none",
  define: { __AF_VERSION__: JSON.stringify(version) },
  write: false
});

const js = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
new Function(js); // fail the build on a bundle that doesn't parse

const css = (await esbuild.transform(fs.readFileSync(path.join(here, "styles.css"), "utf8"), { loader: "css", minify: true })).code;

// Function replacers keep `$&`-style sequences in the bundle from expanding.
const html = fs
  .readFileSync(path.join(here, "template.html"), "utf8")
  .replace("<!-- INLINE_STYLE -->", () => css.replace(/<\/style/gi, "<\\/style"))
  .replace("<!-- INLINE_SCRIPT -->", () => `<script>${js}</script>`);

for (const marker of ["<!-- INLINE_STYLE -->", "<!-- INLINE_SCRIPT -->"]) {
  if (html.includes(marker)) throw new Error(`Template marker ${marker} was not replaced.`);
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outPath, html, "utf8");
console.log(`Built ${outPath} (${(Buffer.byteLength(html, "utf8") / 1024).toFixed(0)} KiB)`);
