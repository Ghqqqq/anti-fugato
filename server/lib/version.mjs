import fs from "node:fs";

// Both server/lib/version.mjs and the bundled server/dist/*.mjs sit two levels
// below the plugin root, so the same relative URL finds package.json.
function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const VERSION = readVersion();
