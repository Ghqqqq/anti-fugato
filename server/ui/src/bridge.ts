// Connection to the MCP Apps host (Antigravity) and the anti-fugato server.
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext
} from "@modelcontextprotocol/ext-apps";
import { z } from "zod";
import { toFileUri } from "./format";
import type { LiveState } from "./types";

declare const __AF_VERSION__: string;

export const app = new App({ name: "anti-fugato-live", version: __AF_VERSION__ }, {});

export function applyHostContext(ctx?: McpUiHostContext | null) {
  if (!ctx) return;
  const theme = ctx.theme;
  if (theme === "light" || theme === "dark") {
    document.documentElement.dataset.theme = theme;
    applyDocumentTheme(theme);
  }
  // Hosts may share their design tokens; the stylesheet maps them onto ours
  // so the pane picks up the host's surfaces, text colours and fonts.
  const vars = ctx.styles?.variables;
  if (vars) applyHostStyleVariables(vars);
  const fonts = ctx.styles?.css?.fonts;
  if (fonts) applyHostFonts(fonts);
}

export async function pollState(): Promise<LiveState | null> {
  const res = await app.callServerTool({ name: "app_poll_state", arguments: {} });
  const sc = (res as { structuredContent?: LiveState })?.structuredContent;
  return sc && Array.isArray(sc.jobs) ? sc : null;
}

export async function callAction(name: string, args: Record<string, unknown>): Promise<void> {
  const res = (await app.callServerTool({ name, arguments: args })) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
  if (res?.isError) {
    const text = res.content?.find(c => c.type === "text")?.text || "Request failed";
    throw new Error(text.replace(/^Error:\s*/, ""));
  }
}

/** Opens a file in Antigravity's side pane. */
export async function openFile(cwd: string | null | undefined, filePath: string): Promise<"ok" | "not-a-path" | "failed"> {
  const uri = toFileUri(cwd, filePath);
  if (!uri) return "not-a-path";
  // Antigravity-specific request, outside the typed MCP Apps method set.
  const request = app.request.bind(app) as (req: { method: string; params: unknown }, schema: z.ZodTypeAny) => Promise<unknown>;
  try {
    await request(
      { method: "com.google.antigravity/toggle-aux-pane", params: { tabType: "fileView", uri } },
      z.object({ isError: z.boolean().optional() }).passthrough()
    );
    return "ok";
  } catch {
    return "failed";
  }
}

/**
 * Diagnostics: tell the server which host-context fields Antigravity provides
 * (for example a conversation id the pane could scope to). Send up to 120 CSS
 * variables with short string values, but only key names for custom CSS. The
 * server further restricts which token values it records.
 */
export function reportHostContext(): void {
  const ctx = app.getHostContext() as Record<string, unknown> | undefined;
  if (!ctx) return;
  const { styles, ...rest } = ctx;
  const styleObj = styles as { variables?: Record<string, unknown>; css?: Record<string, unknown> } | undefined;
  const variables = Object.entries(styleObj?.variables || {});
  const context = {
    ...rest,
    styles: styleObj ? {
      variableCount: variables.length,
      css: Object.keys(styleObj.css || {}),
      variables: Object.fromEntries(variables
        .filter(([name, value]) => /^--[a-z0-9-]{1,64}$/.test(name) && typeof value === "string" && value.length <= 200)
        .slice(0, 120))
    } : null
  };
  void app.callServerTool({ name: "app_report_host_context", arguments: { context } }).catch(() => undefined);
}
