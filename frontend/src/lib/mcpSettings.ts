import type { McpToolInfo } from "../types/agent";

export type McpSettings = { serverUrl: string; token: string; tools: McpToolInfo[]; enabledTools: string[]; enabled: boolean };

const KEY = "shopkeeper-agent-mcp-settings-v1";

export function loadMcpSettings(): McpSettings {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored) return { serverUrl: "", token: "", tools: [], enabledTools: [], enabled: false, ...JSON.parse(stored) };
  } catch { /* Ignore malformed local settings. */ }
  return { serverUrl: "", token: "", tools: [], enabledTools: [], enabled: false };
}

export function saveMcpSettings(settings: McpSettings) {
  localStorage.setItem(KEY, JSON.stringify(settings));
}
