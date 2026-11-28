/**
 * 智能体类型定义
 * 定义问数智能体前端使用的 SSE 事件、流程步骤和聊天消息类型
 */
export type ProgressStatus = "running" | "retrying" | "success" | "error";

export type ProgressEvent = {
  type: "progress";
  step: string;
  status: ProgressStatus;
};

export type ResultEvent = {
  type: "result";
  data: unknown;
  truncated?: boolean;
  row_limit?: number;
};

export type NoticeEvent = {
  type: "notice";
  message: string;
};

export type ErrorEvent = {
  type: "error";
  message: string;
};

export type McpToolCallEvent = { type: "mcp_tool_call"; call_id: string; name: string; args: unknown };
export type McpToolResultEvent = { type: "mcp_tool_result"; call_id: string; name: string; result: string; is_error: boolean };
export type McpAnswerEvent = { type: "mcp_answer"; message: string };

export type AgentEvent = ProgressEvent | ResultEvent | NoticeEvent | ErrorEvent | McpToolCallEvent | McpToolResultEvent | McpAnswerEvent;

export type McpToolInfo = { name: string; description: string; input_schema: Record<string, unknown> };
export type McpToolActivity = { callId: string; name: string; args: unknown; result?: string; isError?: boolean; status: "running" | "done" };

export type StepState = {
  step: string;
  status: ProgressStatus;
  updatedAt: number;
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  status?: "streaming" | "done" | "error";
  steps?: StepState[];
  result?: unknown;
  resultTruncated?: boolean;
  error?: string;
  mcpToolCalls?: McpToolActivity[];
};

export type ChatSession = {
  id: string;
  title: string;
  updatedAt: number;
  dataset: string;
  messages: ChatMessage[];
};
