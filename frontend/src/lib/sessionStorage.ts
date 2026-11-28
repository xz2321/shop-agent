import type { ChatSession } from "../types/agent";

const STORAGE_KEY = "shopkeeper-agent:sessions:v1";

export type PersistedSessions = {
  sessions: ChatSession[];
  activeSessionId: string;
};

export function loadSessions(): PersistedSessions {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<PersistedSessions>;
      if (Array.isArray(saved.sessions)) {
        return normalizeSessions(saved);
      }
    }
  } catch {
    // Ignore malformed or unavailable browser storage and start a fresh local session.
  }

  return { sessions: [], activeSessionId: "" };
}

export async function fetchSessions(): Promise<PersistedSessions> {
  const response = await fetch("/api/sessions");
  if (!response.ok) throw new Error("读取 SQLite 会话失败");
  const saved = (await response.json()) as Partial<PersistedSessions>;
  if (!Array.isArray(saved.sessions)) throw new Error("会话数据格式无效");
  const local = normalizeSessions(saved);
  return local;
}

export async function persistSessions(value: PersistedSessions): Promise<void> {
  const response = await fetch("/api/sessions", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
  });
  if (!response.ok) throw new Error("保存到 SQLite 失败");
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore unavailable browser storage after the server copy is saved.
  }
}

export function normalizeSessions(saved: Partial<PersistedSessions>): PersistedSessions {
  const sessions = (Array.isArray(saved.sessions) ? saved.sessions : []).map((session) => ({
    ...session,
    messages: (Array.isArray(session.messages) ? session.messages : []).map((message) => {
      if (message.role === "assistant" && message.status === "streaming") {
        return {
          ...message,
          status: "error" as const,
          content: "页面刷新时查询中断，已保留此前的会话记录。",
          error: "页面刷新导致查询中断。",
          steps: message.steps?.map((step) =>
            step.status === "running" || step.status === "retrying"
              ? { ...step, status: "error" as const }
              : step,
          ),
        };
      }
      return message;
    }),
  })).filter((session) => session.messages.length > 0);
  const activeSessionId = sessions.some((session) => session.id === saved.activeSessionId)
    ? saved.activeSessionId as string
    : sessions[0]?.id ?? "";
  return { sessions, activeSessionId };
}

