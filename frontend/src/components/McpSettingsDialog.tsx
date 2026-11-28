/**
 * MCP 工具连接设置
 *
 * 与主界面同一套令牌：圆角只到 10px、按钮只有主/次两种、标题层级只两级。
 */
import { useEffect, useState } from "react";
import { LoaderCircle, PlugZap, RefreshCw, X } from "lucide-react";
import { fetchMcpTools } from "../lib/agentApi";
import type { McpToolInfo } from "../types/agent";
import type { McpSettings } from "../lib/mcpSettings";

export function McpSettingsDialog({ open, settings, onClose, onSave }: {
  open: boolean;
  settings: McpSettings;
  onClose: () => void;
  onSave: (settings: McpSettings) => void;
}) {
  const [serverUrl, setServerUrl] = useState(settings.serverUrl);
  const [token, setToken] = useState(settings.token);
  const [tools, setTools] = useState<McpToolInfo[]>(settings.tools);
  const [enabledTools, setEnabledTools] = useState<string[]>(settings.enabledTools);
  const [useMcp, setUseMcp] = useState(settings.enabled);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setServerUrl(settings.serverUrl);
    setToken(settings.token);
    setTools(settings.tools);
    setEnabledTools(settings.enabledTools);
    setUseMcp(settings.enabled);
    setError("");
  }, [open, settings]);

  if (!open) return null;

  const connect = async () => {
    setLoading(true);
    setError("");
    try {
      const found = await fetchMcpTools({ serverUrl, token });
      setTools(found);
      setEnabledTools((current) => current.filter((name) => found.some((tool) => tool.name === name)));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  };

  const save = () => {
    if (useMcp && (!serverUrl.trim() || enabledTools.length === 0)) {
      setError("启用 MCP 问答前，请连接服务并至少勾选一个工具。");
      return;
    }
    onSave({ serverUrl: serverUrl.trim(), token, tools, enabledTools, enabled: useMcp });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mcp-title"
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-ink/10 bg-surface shadow-panel">
        <header className="flex items-start justify-between gap-4 border-b border-ink/10 px-5 py-4">
          <div>
            <h2 id="mcp-title" className="text-[16px] font-semibold tracking-tight text-ink">
              MCP 工具连接
            </h2>
            <p className="mt-1 text-[12.5px] leading-5 text-ink/55">
              连接 Streamable HTTP MCP 服务，选择本次允许模型调用的工具。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-sm text-ink/50 transition-colors hover:bg-ink/5 hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <label className="block text-[12.5px] font-medium text-ink/70">
            MCP 服务地址
            <input
              value={serverUrl}
              onChange={(event) => setServerUrl(event.target.value)}
              placeholder="http://127.0.0.1:8001/mcp 或 https://example.com/mcp"
              className="mt-1.5 w-full rounded-sm border border-ink/15 bg-parchment/60 px-3 py-2 font-mono text-[12.5px] text-ink outline-none transition-colors focus:border-moss/60 focus:bg-white"
            />
          </label>

          <label className="block text-[12.5px] font-medium text-ink/70">
            Bearer Token（可选）
            <input
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="仅在服务要求时填写"
              autoComplete="off"
              className="mt-1.5 w-full rounded-sm border border-ink/15 bg-parchment/60 px-3 py-2 text-[12.5px] text-ink outline-none transition-colors focus:border-moss/60 focus:bg-white"
            />
          </label>

          <button
            type="button"
            disabled={loading || !serverUrl.trim()}
            onClick={() => void connect()}
            className="inline-flex items-center gap-2 rounded-sm border border-ink/20 px-3 py-2 text-[12.5px] font-medium text-ink/80 transition-colors hover:border-ink/35 hover:bg-parchment disabled:opacity-40"
          >
            {loading ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : tools.length ? (
              <RefreshCw className="h-3.5 w-3.5" />
            ) : (
              <PlugZap className="h-3.5 w-3.5" />
            )}
            {loading ? "正在连接…" : tools.length ? "刷新工具列表" : "连接并读取工具"}
          </button>

          {error && (
            <p
              role="alert"
              className="rounded-sm border-l-2 border-tomato bg-tomato/[0.06] px-3 py-2 text-[12.5px] leading-5 text-tomato"
            >
              {error}
            </p>
          )}

          {tools.length > 0 && (
            <section className="overflow-hidden rounded-sm border border-ink/10">
              <div className="flex items-center justify-between border-b border-ink/10 bg-parchment/50 px-3 py-2">
                <span className="text-[12px] font-medium text-ink/60">已发现工具</span>
                <span className="font-mono text-[10px] tabular-nums text-ink/45">
                  {String(tools.length).padStart(2, "0")}
                </span>
              </div>
              <div className="max-h-64 divide-y divide-ink/[0.07] overflow-y-auto">
                {tools.map((tool) => (
                  <label
                    key={tool.name}
                    className="flex cursor-pointer gap-3 px-3 py-2.5 transition-colors hover:bg-moss/[0.04]"
                  >
                    <input
                      type="checkbox"
                      checked={enabledTools.includes(tool.name)}
                      onChange={(event) =>
                        setEnabledTools((current) =>
                          event.target.checked
                            ? [...current, tool.name]
                            : current.filter((name) => name !== tool.name),
                        )
                      }
                      className="mt-1 accent-[#186a4c]"
                    />
                    <span className="min-w-0">
                      <span className="block font-mono text-[12.5px] font-medium text-ink">
                        {tool.name}
                      </span>
                      <span className="mt-0.5 block text-[12px] leading-5 text-ink/55">
                        {tool.description || "没有提供说明"}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </section>
          )}

          <label className="flex items-start gap-3 rounded-sm border border-moss/20 bg-moss/[0.05] px-3 py-2.5">
            <input
              type="checkbox"
              checked={useMcp}
              onChange={(event) => setUseMcp(event.target.checked)}
              className="mt-0.5 accent-[#186a4c]"
            />
            <span>
              <span className="text-[12.5px] font-medium text-ink">用 MCP 工具回答新问题</span>
              <span className="mt-0.5 block text-[12px] leading-5 text-ink/55">
                关闭时继续使用项目原有的 LangGraph 问数流程。
              </span>
            </span>
          </label>

          <p className="text-[11.5px] leading-5 text-ink/45">
            连接信息和 Token 保存在当前浏览器。仅启用你信任的工具；工具会由后端服务调用。
          </p>
        </div>

        <footer className="flex justify-end gap-2 border-t border-ink/10 bg-parchment/40 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-sm border border-ink/15 px-4 py-2 text-[13px] text-ink/75 transition-colors hover:bg-ink/[0.04]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={save}
            className="rounded-sm bg-ink px-4 py-2 text-[13px] font-medium text-parchment transition-colors hover:bg-soot"
          >
            保存设置
          </button>
        </footer>
      </div>
    </div>
  );
}
