// Minimal MCP Apps host for previewing Fugato Live without Antigravity.
// Query string: ?state=<fixture>&theme=dark|light
//   state  one of the keys in fixtures.ts (default: workers)
//   theme  host theme sent in hostContext (default: dark)
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { FIXTURES } from "./fixtures";

declare const LIVE_APP_HTML: string;

const params = new URLSearchParams(location.search);
const stateKey = params.get("state") || "workers";
const theme = params.get("theme") === "light" ? "light" : "dark";
const fixture = FIXTURES[stateKey] || FIXTURES.workers;

document.documentElement.dataset.theme = theme;

const frame = document.createElement("iframe");
frame.title = "Fugato Live";
document.getElementById("pane")!.appendChild(frame);

const calls: string[] = [];
(window as any).__previewCalls = calls;

const bridge = new AppBridge(
  null,
  { name: "anti-fugato-preview", version: "0.0.0" },
  { openLinks: {}, serverTools: {}, logging: {} },
  {
    hostContext: {
      theme,
      displayMode: "inline",
      availableDisplayModes: ["inline"],
      locale: navigator.language,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
    }
  }
);

bridge.oncalltool = async params => {
  calls.push(params.name);
  if (params.name === "app_poll_state") {
    return { content: [{ type: "text", text: "ok" }], structuredContent: fixture };
  }
  return { content: [{ type: "text", text: `${params.name} (preview)` }], structuredContent: { ok: true } };
};
bridge.onopenlink = async () => ({});
bridge.oninitialized = () => {
  document.documentElement.dataset.ready = "true";
  // Antigravity delivers the codex_open_live result (with any focus) after init.
  void bridge.sendToolResult({ content: [{ type: "text", text: "Fugato Live opened" }], structuredContent: fixture });
};

// Listen before the view loads: the app sends ui/initialize while it parses,
// before the iframe's load event fires. The WindowProxy survives the srcdoc
// navigation, so the transport keeps matching the view's messages.
const win = frame.contentWindow!;
void bridge.connect(new PostMessageTransport(win, win)).then(() => {
  frame.srcdoc = LIVE_APP_HTML;
});
