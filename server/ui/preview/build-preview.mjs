#!/usr/bin/env node
// Builds server/ui/preview/dist/preview.html: a self-contained page that hosts
// the built Codex Live app (server/dist/live-app.html) inside a mock MCP Apps
// host with fixture data. Run `npm run build:ui` first.
//   PREVIEW_LIVE_HTML=<file>  preview another build (e.g. an older release)
//   PREVIEW_OUT=<file>        write somewhere other than preview/dist
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const liveHtmlPath = path.resolve(process.env.PREVIEW_LIVE_HTML || path.join(here, "../../dist/live-app.html"));
const outDir = path.join(here, "dist");
const outPath = path.resolve(process.env.PREVIEW_OUT || path.join(outDir, "preview.html"));

if (!fs.existsSync(liveHtmlPath)) {
  throw new Error(`Missing ${liveHtmlPath}. Run npm run build:ui first.`);
}

const result = await esbuild.build({
  entryPoints: [path.join(here, "host.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  write: false,
  define: { LIVE_APP_HTML: JSON.stringify(fs.readFileSync(liveHtmlPath, "utf8")) }
});

const js = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Fugato Live preview</title>
<link rel="icon" href="data:,">
<style>
  html,body{margin:0;height:100%}
  :root[data-theme="dark"] body{background:#111}
  :root[data-theme="light"] body{background:#fff}
  #pane{height:100%}
  #pane iframe{display:block;width:100%;height:100%;border:0}
</style>
</head>
<body>
<div id="pane"></div>
<script>${js}</script>
</body>
</html>
`;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, html, "utf8");
console.log(`Built ${outPath} (${Buffer.byteLength(html, "utf8")} bytes)`);
