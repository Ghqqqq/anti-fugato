#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const entryPath = path.join(__dirname, "app.ts");
const templatePath = path.join(__dirname, "template.html");
const outDir = path.resolve(__dirname, "../dist");
const outPath = path.join(outDir, "live-app.html");

const result = await esbuild.build({
  entryPoints: [entryPath],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  write: false
});

const jsCode = result.outputFiles[0].text;
// Escape </script> inside bundled JS to keep single-file HTML valid
const safeJs = jsCode.replace(/<\/script/gi, "<\\/script");

// Validate JS parses cleanly before embedding
new Function(safeJs);

const template = fs.readFileSync(templatePath, "utf8");
// IMPORTANT: Use a function replacer so `$&`, `$'`, and `` $` `` in minified JS are never expanded!
const html = template.replace("<!-- INLINE_SCRIPT -->", () => `<script>${safeJs}</script>`);

if (html.includes("<!-- INLINE_SCRIPT -->")) {
  throw new Error("Template placeholder <!-- INLINE_SCRIPT --> was not replaced.");
}
if ((html.match(/<!doctype/gi) || []).length !== 1) {
  throw new Error("Corrupted HTML bundle: unexpected <!doctype count.");
}

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(outPath, html, "utf8");
console.log(`Built ${outPath} (${Buffer.byteLength(html, "utf8")} bytes)`);
