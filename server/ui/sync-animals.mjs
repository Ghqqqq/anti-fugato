#!/usr/bin/env node
// The animals of Fugato Live are drawn in Herdr Link's assets/scene.json. This writes the
// copy that the pane uses: node server/ui/sync-animals.mjs [scene.json]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const COPY = fileURLToPath(new URL("./src/sprites.ts", import.meta.url));
export const SCENE = process.env.HERDR_LINK_SCENE || path.join(os.homedir(), "Documents/herdr-link/assets/scene.json");

export function spritesModule(scene) {
  const poses = ["look", "a", "b", "rest"];
  const animals = Object.fromEntries(["claude", "codex", "agy"].map(kind =>
    [kind, Object.fromEntries(poses.map(pose => [pose, scene.sprites[kind][pose]]))]));
  const used = [...new Set(JSON.stringify(animals).match(/"[a-z.]+"(?!:)/g).join("").replace(/[".]/g, ""))].sort();
  const inks = Object.fromEntries(used.map(ink => [ink, [scene.inks.light[ink], scene.inks.dark[ink]]]));
  const lines = value => JSON.stringify(value, null, 2).replace(/\[\s+([^\]]+?)\s+\]/g, (_, rows) => `[${rows.replace(/\s+/g, " ")}]`);
  return `// Written by server/ui/sync-animals.mjs from Herdr Link's assets/scene.json. Change the drawings there.\n`
    + `/** Ink -> its tone on a light and on a dark page. */\nexport const INKS: Record<string, string[]> = ${lines(inks)};\n`
    + `export const ANIMALS: Record<"claude" | "codex" | "agy", Record<"look" | "a" | "b" | "rest", string[]>> = ${lines(animals)};\n`;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(COPY, spritesModule(JSON.parse(fs.readFileSync(process.argv[2] ?? SCENE, "utf8"))));
}
