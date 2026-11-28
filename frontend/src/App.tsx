/**
 * 前端应用主组件
 * 负责聊天会话状态、SSE 事件消费和整体页面布局
 */
import {
  BarChart3,
  DatabaseZap,
  Eraser,
  MessageSquarePlus,
  PlugZap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Composer } from "./components/Composer";
import { DatasetUploadDialog } from "./components/DatasetUploadDialog";
import { EmptyState } from "./components/EmptyState";
import { MessageBubble } from "./components/MessageBubble";
import { McpSettingsDialog } from "./components/McpSettingsDialog";
import { streamMcpQuery, streamQuery } from "./lib/agentApi";
import { cn, formatTime, summarizeResult } from "./lib/format";
import { loadMcpSettings, saveMcpSettings, type McpSettings } from "./lib/mcpSettings";
import { fetchSessions, loadSessions, persistSessions } from "./lib/sessionStorage";
import type { AgentEvent, ChatMessage, ChatSession, StepState } from "./types/agent";

const examples = [
  "统计 2025 年第一季度各大区的 GMV，并按 GMV 从高到低排序",
  "统计 2025 年 3 月各商品品类的销量和销售额",
  "查询华东地区 2025 年第一季度销售额最高的前 5 个商品",
  "按会员等级统计 2025 年第一季度的订单数和销售额",
];

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "Vite /api proxy";

function makeId() {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function upsertStep(steps: StepState[] = [], event: Extract<AgentEvent, { type: "progress" }>) {
  const next = steps.filter((item) => item.step !== event.step);
  next.push({
    step: event.step,
    status: event.status,
    updatedAt: Date.now(),
  });
  return next;
}

export default function App() {
  const [sessionState, setSessionState] = useState(loadSessions);
  const [sessionReady, setSessionReady] = useState(false);
  const [sessionError, setSessionError] = useState("");
  const persistenceQueue = useRef<Promise<void>>(Promise.resolve());
  const { sessions, activeSessionId } = sessionState;
  const [pendingSession, setPendingSession] = useState<ChatSession | null>(() => sessions.length === 0 ? {
    id: makeId(), title: "新会话", updatedAt: Date.now(), dataset: "", messages: [],
  } : null);
  const activeSession = pendingSession ?? sessions.find((session) => session.id === activeSessionId) ?? sessions[0];
  const messages = activeSession?.messages ?? [];
  const [draft, setDraft] = useState("");
  const [activeController, setActiveController] = useState<AbortController | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [mcpDialogOpen, setMcpDialogOpen] = useState(false);
  const [mcpSettings, setMcpSettings] = useState<McpSettings>(loadMcpSettings);
  const [knowledgeBases, setKnowledgeBases] = useState<Array<{ id: string; name: string; tables: string[] }>>([]);
  const [datasetError, setDatasetError] = useState("");
  const [datasetsReady, setDatasetsReady] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const isStreaming = Boolean(activeController);
  const selectedDataset = activeSession?.dataset ?? "";
  const scopeAvailable = sessionReady && (mcpSettings.enabled || (datasetsReady && !datasetError && (!selectedDataset || knowledgeBases.some((item) => item.id === selectedDataset))));
  const canSubmit = draft.trim().length > 0 && !isStreaming && scopeAvailable;

  useEffect(() => {
    let active = true;
    const migrateOrLoad = async () => {
      const local = loadSessions();
      try {
        const stored = await fetchSessions();
        if (stored.sessions.length > 0) {
          if (!active) return;
          setSessionState(stored);
          setPendingSession(null);
        } else {
          if (local.sessions.length > 0) await persistSessions(local);
          if (!active) return;
          setSessionState(local);
        }
        if (active) setSessionError("");
      } catch (error) {
        if (!active) return;
        setSessionState(local);
        setSessionError(error instanceof Error ? error.message : "SQLite 会话服务暂不可用");
      } finally {
        if (active) setSessionReady(true);
      }
    };
    void migrateOrLoad();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!sessionReady) return;
    const snapshot = sessionState;
    const timer = setTimeout(() => {
      persistenceQueue.current = persistenceQueue.current
        .catch(() => undefined)
        .then(() => persistSessions(snapshot))
        .then(() => setSessionError(""))
        .catch((error: unknown) => {
          setSessionError(error instanceof Error ? error.message : "保存会话到 SQLite 失败");
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [sessionState, sessionReady]);

  const refreshKnowledgeBases = async () => {
    try {
      const response = await fetch(`${import.meta.env.VITE_API_BASE_URL?.replace(/\/$/, "") ?? ""}/api/datasets/knowledge-bases`);
      if (!response.ok) throw new Error("知识库列表加载失败，请重试");
      const items = (await response.json()) as Array<{ id: string; name: string; tables: string[] }>;
      setKnowledgeBases(items);
      // Upgrade sessions created before table scopes were replaced by knowledge-base scopes.
      setSessionState((current) => ({
        ...current,
        sessions: current.sessions.map((session) => {
          if (!session.dataset || items.some((item) => item.id === session.dataset)) return session;
          const matchingBase = items.find((item) => item.tables.includes(session.dataset));
          return matchingBase ? { ...session, dataset: matchingBase.id } : session;
        }),
      }));
      setDatasetError("");
      setDatasetsReady(true);
    } catch {
      setDatasetError("知识库列表加载失败，请重试");
    }
  };

  useEffect(() => { void refreshKnowledgeBases(); }, []);

  const completedCount = useMemo(
    () => messages.filter((message) => message.role === "assistant" && message.status === "done").length,
    [messages],
  );
  const recentSessions = useMemo(
    () => [...sessions].sort((left, right) => right.updatedAt - left.updatedAt),
    [sessions],
  );

  useEffect(() => {
    // 空状态没有消息，不要自动滚到底部，否则首屏标题会被推出视口
    if (messages.length === 0) return;
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages]);

  const startQuery = async (rawQuery = draft) => {
    const query = rawQuery.trim();
    if (!query || isStreaming || !scopeAvailable) return;

    const userMessage: ChatMessage = {
      id: makeId(),
      role: "user",
      content: query,
      createdAt: Date.now(),
    };

    const assistantId = makeId();
    const assistantMessage: ChatMessage = {
      id: assistantId,
      role: "assistant",
      content: mcpSettings.enabled ? "正在连接 MCP 工具..." : "正在连接问数智能体...",
      createdAt: Date.now(),
      status: "streaming",
      steps: [],
    };
    const baseSession = activeSession;
    if (!baseSession) return;
    const sessionId = baseSession.id;
    const queryDataset = selectedDataset;

    const controller = new AbortController();
    setActiveController(controller);
    setDraft("");
    setSessionState((current) => {
      const existing = current.sessions.find((session) => session.id === sessionId);
      const nextSession = {
        ...(existing ?? baseSession),
        title: (existing ?? baseSession).messages.length === 0 ? query.slice(0, 48) : (existing ?? baseSession).title,
        updatedAt: Date.now(),
        messages: [...(existing ?? baseSession).messages, userMessage, assistantMessage],
      };
      return {
        sessions: existing
          ? current.sessions.map((session) => session.id === sessionId ? nextSession : session)
          : [nextSession, ...current.sessions],
        activeSessionId: sessionId,
      };
    });
    setPendingSession(null);

    const onEvent = (event: AgentEvent) => {
      setSessionState((current) => ({
        ...current,
        sessions: current.sessions.map((session) => session.id !== sessionId ? session : {
          ...session,
          updatedAt: Date.now(),
          messages: session.messages.map((message) => {
          if (message.id !== assistantId) return message;

          if (event.type === "progress") {
            return {
              ...message,
              content:
                event.status === "retrying"
                  ? "SQL 执行失败，正在修正并重试……"
                  : event.status === "running"
                    ? `正在执行：${event.step}`
                    : message.content,
              steps: upsertStep(message.steps, event),
            };
          }

          if (event.type === "result") {
            return {
              ...message,
              status: "done",
              content: event.truncated
                ? `结果超过展示上限，仅展示前 ${event.row_limit ?? 1000} 行。`
                : summarizeResult(event.data),
              result: event.data,
              resultTruncated: event.truncated,
            };
          }

          if (event.type === "notice") {
            return {
              ...message,
              status: "done",
              content: event.message,
              result: undefined,
            };
          }

          if (event.type === "mcp_tool_call") {
            return {
              ...message,
              content: `正在调用 MCP 工具：${event.name}`,
              mcpToolCalls: [...(message.mcpToolCalls ?? []), {
                callId: event.call_id, name: event.name, args: event.args, status: "running",
              }],
            };
          }

          if (event.type === "mcp_tool_result") {
            return {
              ...message,
              mcpToolCalls: (message.mcpToolCalls ?? []).map((call) => call.callId === event.call_id
                ? { ...call, result: event.result, isError: event.is_error, status: "done" }
                : call),
            };
          }

          if (event.type === "mcp_answer") {
            return { ...message, status: "done", content: event.message };
          }

          if (event.type === "error") {
            return { ...message, status: "error", content: "这次查询没有成功。", error: event.message };
          }

          return message;
        }),
        }),
      }));
    };

    try {
      if (mcpSettings.enabled) {
        await streamMcpQuery(query, mcpSettings, { signal: controller.signal, onEvent });
      } else {
        await streamQuery(query, { knowledgeBaseId: queryDataset || undefined, signal: controller.signal, onEvent });
      }
      setSessionState((current) => ({
        ...current,
        sessions: current.sessions.map((session) => session.id !== sessionId ? session : {
          ...session,
          updatedAt: Date.now(),
          messages: session.messages.map((message) =>
            message.id === assistantId && message.status === "streaming"
              ? { ...message, status: "done", content: "流程已结束，后端未返回查询结果。" }
              : message,
          ),
        }),
      }));
    } catch (error) {
      const isAbort = error instanceof DOMException && error.name === "AbortError";
      setSessionState((current) => ({
        ...current,
        sessions: current.sessions.map((session) => session.id !== sessionId ? session : {
          ...session,
          updatedAt: Date.now(),
          messages: session.messages.map((message) =>
            message.id === assistantId
              ? {
                  ...message,
                  status: isAbort ? "done" : "error",
                  content: isAbort ? "已停止本次查询。" : "无法连接问数接口。",
                  error: isAbort ? undefined : error instanceof Error ? error.message : String(error),
                }
              : message,
          ),
        }),
      }));
    } finally {
      setActiveController(null);
    }
  };

  const stopQuery = () => {
    activeController?.abort();
  };

  const clearConversation = () => {
    if (isStreaming) return;
    setSessionState((current) => ({
      ...current,
      sessions: current.sessions.map((session) => session.id === activeSessionId
        ? { ...session, title: "新会话", updatedAt: Date.now(), messages: [] }
        : session),
    }));
    setDraft("");
  };

  const createSession = () => {
    if (isStreaming) return;
    const session: ChatSession = {
      id: makeId(),
      title: "新会话",
      updatedAt: Date.now(),
      dataset: selectedDataset,
      messages: [],
    };
    setPendingSession(session);
    setDraft("");
  };

  const selectSession = (session: ChatSession) => {
    if (isStreaming) return;
    setPendingSession(null);
    setSessionState((current) => ({ ...current, activeSessionId: session.id }));
    setDraft("");
  };

  const changeDataset = (dataset: string) => {
    if (pendingSession) {
      setPendingSession((current) => current ? { ...current, dataset, updatedAt: Date.now() } : current);
      return;
    }
    setSessionState((current) => ({
      ...current,
      sessions: current.sessions.map((session) => session.id === activeSessionId
        ? { ...session, dataset, updatedAt: Date.now() }
        : session),
    }));
  };


  return (
    <div className="h-dvh overflow-hidden bg-parchment text-ink">
      <div className="grid h-full min-h-0 overflow-hidden lg:grid-cols-[272px_minmax(0,1fr)]">
        <aside className="hidden min-h-0 flex-col border-r border-ink/10 bg-[#efede6] lg:flex">
          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-ink/10 px-4">
            <div className="grid h-7 w-7 place-items-center rounded-sm bg-ink text-parchment">
              <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold tracking-tight">
                电商问数
              </div>
              <div className="truncate font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink/50">
                shopkeeper / agent
              </div>
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-3 py-3.5">
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={createSession}
                disabled={isStreaming}
                className="flex h-9 w-full items-center gap-2 rounded-md bg-ink px-3 text-[13px] font-medium text-parchment transition-colors hover:bg-soot disabled:cursor-not-allowed disabled:bg-ink/30"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
                新会话
              </button>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setUploadOpen(true)}
                  disabled={isStreaming}
                  className="flex h-8 items-center justify-center gap-1.5 rounded-sm border border-ink/15 text-[11.5px] text-ink/70 transition-colors hover:border-ink/30 hover:bg-surface disabled:opacity-40"
                >
                  <DatabaseZap className="h-3.5 w-3.5" aria-hidden="true" />
                  知识库
                </button>
                <button
                  type="button"
                  onClick={() => setMcpDialogOpen(true)}
                  disabled={isStreaming}
                  className={cn(
                    "flex h-8 items-center justify-center gap-1.5 rounded-sm border text-[11.5px] transition-colors disabled:opacity-40",
                    mcpSettings.enabled
                      ? "border-moss/40 bg-moss/[0.06] text-moss"
                      : "border-ink/15 text-ink/70 hover:border-ink/30 hover:bg-surface",
                  )}
                >
                  <PlugZap className="h-3.5 w-3.5" aria-hidden="true" />
                  MCP
                </button>
              </div>
            </div>

            {recentSessions.length > 0 && (
              <section>
                <div className="mb-1.5 flex items-center justify-between px-1 font-mono text-[10px] uppercase tracking-[0.16em] text-ink/55">
                  <span>会话</span>
                  <span className="tabular-nums">
                    {String(recentSessions.length).padStart(2, "0")}
                  </span>
                </div>
                <div className="space-y-0.5">
                  {recentSessions.map((session) => (
                    <button
                      key={session.id}
                      type="button"
                      disabled={isStreaming}
                      onClick={() => selectSession(session)}
                      className={cn(
                        "w-full rounded-sm px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                        session.id === activeSessionId
                          ? "bg-ink/[0.07] text-ink"
                          : "text-ink/60 hover:bg-ink/[0.04] hover:text-ink",
                      )}
                    >
                      <span className="block truncate text-[12.5px]">
                        {session.title}
                      </span>
                      <span className="mt-0.5 block font-mono text-[9.5px] text-ink/45">
                        {formatTime(session.updatedAt)}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

          </div>

          <div className="shrink-0 border-t border-ink/10 px-4 py-3">
            <div className="flex items-center justify-between gap-3 font-mono text-[10px] text-ink/50">
              <span className="truncate" title={API_BASE_URL}>
                {API_BASE_URL}
              </span>
              <span className="shrink-0 tabular-nums">
                {completedCount} 次完成
              </span>
            </div>
          </div>
        </aside>

        <main className="flex min-h-0 min-w-0 flex-col">
          <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-ink/10 px-4 sm:px-6">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="grid h-7 w-7 shrink-0 place-items-center rounded-sm bg-ink text-parchment lg:hidden">
                <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-[13px] font-semibold tracking-tight">
                  智能数据分析 Agent
                </div>
                <div className="hidden truncate font-mono text-[10px] uppercase tracking-[0.12em] text-ink/50 sm:block">
                  fastapi · sse · langgraph
                  {mcpSettings.enabled ? " · mcp" : ""}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={createSession}
                disabled={isStreaming}
                className="grid h-8 w-8 place-items-center rounded-sm text-ink/60 transition-colors hover:bg-ink/5 hover:text-ink disabled:opacity-35 lg:hidden"
                title="新会话"
                aria-label="新会话"
              >
                <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setUploadOpen(true)}
                disabled={isStreaming}
                className="grid h-8 w-8 place-items-center rounded-sm text-ink/60 transition-colors hover:bg-ink/5 hover:text-ink disabled:opacity-35 lg:hidden"
                title="知识库管理"
                aria-label="知识库管理"
              >
                <DatabaseZap className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setMcpDialogOpen(true)}
                disabled={isStreaming}
                className={cn(
                  "grid h-8 w-8 place-items-center rounded-sm transition-colors disabled:opacity-35 lg:hidden",
                  mcpSettings.enabled
                    ? "text-moss"
                    : "text-ink/60 hover:bg-ink/5 hover:text-ink",
                )}
                title="MCP 工具设置"
                aria-label="MCP 工具设置"
              >
                <PlugZap className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={clearConversation}
                disabled={messages.length === 0 || isStreaming}
                className="grid h-8 w-8 place-items-center rounded-sm text-ink/60 transition-colors hover:bg-ink/5 hover:text-ink disabled:cursor-not-allowed disabled:opacity-30"
                title="清空当前会话"
                aria-label="清空当前会话"
              >
                <Eraser className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </header>

          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            {messages.length === 0 ? (
              <EmptyState
                examples={examples}
                onUseExample={(example) => setDraft(example)}
              />
            ) : (
              <div className="mx-auto flex w-full max-w-[760px] flex-col gap-9 px-5 py-8 sm:px-8">
                {messages.map((message) => (
                  <MessageBubble key={message.id} message={message} />
                ))}
              </div>
            )}
          </div>

          <Composer
            value={draft}
            disabled={!canSubmit}
            isStreaming={isStreaming}
            onChange={setDraft}
            onSubmit={() => startQuery()}
            onStop={stopQuery}
          />

          <div className="shrink-0 border-t border-ink/[0.07] bg-parchment px-5 pb-2.5 pt-2 sm:px-8">
            <div className="mx-auto w-full max-w-[860px]">
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-ink/60">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      isStreaming ? "bg-brass" : "bg-moss",
                    )}
                    aria-hidden="true"
                  />
                  {isStreaming ? "运行中" : "就绪"}
                </span>

                <label className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-ink/60">
                  范围
                  <select
                    value={selectedDataset}
                    onChange={(event) => changeDataset(event.target.value)}
                    disabled={isStreaming}
                    className="max-w-[58vw] rounded-sm border border-ink/15 bg-surface px-2 py-1 font-sans text-[11px] normal-case tracking-normal text-ink/75 outline-none transition-colors hover:border-ink/30 disabled:opacity-50"
                  >
                    <option value="">全部知识库</option>
                    {knowledgeBases.map((knowledgeBase) => (
                      <option key={knowledgeBase.id} value={knowledgeBase.id}>
                        {knowledgeBase.name}（{knowledgeBase.tables.length} 张表）
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {sessionError && (
                <div
                  role="status"
                  className="mt-2 text-[11px] text-tomato"
                >
                  会话存储提示：{sessionError}
                </div>
              )}

              {datasetError && (
                <div role="alert" className="mt-2 text-[11px] text-tomato">
                  {datasetError}{" "}
                  <button
                    type="button"
                    onClick={() => void refreshKnowledgeBases()}
                    className="underline underline-offset-2"
                  >
                    重试
                  </button>
                </div>
              )}

              {datasetsReady && !datasetError && !scopeAvailable && (
                <div role="alert" className="mt-2 text-[11px] text-tomato">
                  所选数据集已不可用，请重新选择问答范围。
                </div>
              )}
            </div>
          </div>
        </main>
      </div>

      <DatasetUploadDialog
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onImported={() => void refreshKnowledgeBases()}
      />
      <McpSettingsDialog
        open={mcpDialogOpen}
        settings={mcpSettings}
        onClose={() => setMcpDialogOpen(false)}
        onSave={(next) => {
          setMcpSettings(next);
          saveMcpSettings(next);
          setMcpDialogOpen(false);
        }}
      />
    </div>
  );
}
