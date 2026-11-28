/**
 * 消息
 *
 * 用户消息是右侧的深色块；智能体回答是左侧的正文列，没有气泡包裹。
 * 这样才能把注意力留给流程和结果表，而不是六个一样的卡片。
 */
import { Copy } from "lucide-react";
import { Markdown } from "./Markdown";
import { ResultTable } from "./ResultTable";
import { StepRail } from "./StepRail";
import { cn, formatTime, toClipboardText } from "../lib/format";
import type { ChatMessage } from "../types/agent";

export function MessageBubble({ message }: { message: ChatMessage }) {
  const isUser = message.role === "user";
  const hasQueryFlow =
    message.steps?.some((step) => step.step !== "识别问题意图") ?? false;
  const isStreaming = message.status === "streaming";

  const copy = async () => {
    const text = message.result
      ? toClipboardText(message.result)
      : message.content;
    await navigator.clipboard.writeText(text);
  };

  if (isUser) {
    return (
      <article className="flex justify-end">
        <div className="max-w-[78%]">
          <div className="rounded-md bg-ink px-4 py-2.5 text-[15px] leading-7 text-parchment">
            <p className="whitespace-pre-wrap">{message.content}</p>
          </div>
          <div className="mt-1.5 text-right font-mono text-[10px] text-ink/30">
            {formatTime(message.createdAt)}
          </div>
        </div>
      </article>
    );
  }

  return (
    <article className="group max-w-[760px]">
      <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.12em] text-ink/55">
        <span className={cn(isStreaming && "text-moss")}>assistant</span>
        <span aria-hidden="true">·</span>
        <span>{formatTime(message.createdAt)}</span>
        {!isStreaming && (
          <button
            type="button"
            onClick={copy}
            className="ml-auto rounded-sm p-1 text-ink/30 opacity-0 transition hover:bg-ink/5 hover:text-ink/70 focus:opacity-100 group-hover:opacity-100"
            title="复制"
            aria-label="复制"
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="mt-2 flex items-start gap-2">
        {isStreaming && (
          <span
            className="mt-3 h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-moss"
            aria-hidden="true"
          />
        )}
        <div className="min-w-0 flex-1">
          <Markdown text={message.content} />
        </div>
      </div>

      {message.error && (
        <div className="mt-3 rounded-sm border-l-2 border-tomato bg-tomato/[0.06] px-3 py-2 text-[13px] leading-6 text-tomato">
          {message.error}
        </div>
      )}

      {message.mcpToolCalls && message.mcpToolCalls.length > 0 && (
        <section className="mt-4 overflow-hidden rounded-md border border-ink/10">
          <div className="border-b border-ink/10 bg-surface px-3.5 py-2 font-mono text-[10px] uppercase tracking-[0.12em] text-ink/55">
            MCP 工具调用
          </div>
          <div className="divide-y divide-ink/[0.07]">
            {message.mcpToolCalls.map((call) => (
              <details key={call.callId} className="px-3.5 py-2.5">
                <summary className="cursor-pointer text-[13px]">
                  <span className="font-mono font-medium text-ink">
                    {call.name}
                  </span>
                  <span className="ml-2 font-mono text-[10px] uppercase tracking-wide text-ink/45">
                    {call.status === "running"
                      ? "运行中"
                      : call.isError
                        ? "失败"
                        : "完成"}
                  </span>
                </summary>
                <div className="mt-2 space-y-2 pl-3 text-[12px]">
                  <div>
                    <div className="mb-1 font-mono text-[10px] uppercase tracking-wide text-ink/50">
                      参数
                    </div>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-sm bg-ink/[0.035] p-2 font-mono text-[11px]">
                      {JSON.stringify(call.args, null, 2)}
                    </pre>
                  </div>
                  {call.result !== undefined && (
                    <div>
                      <div className="mb-1 font-mono text-[10px] uppercase tracking-wide text-ink/50">
                        返回
                      </div>
                      <pre
                        className={cn(
                          "max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-sm p-2 font-mono text-[11px]",
                          call.isError
                            ? "bg-tomato/10 text-tomato"
                            : "bg-ink/[0.035]",
                        )}
                      >
                        {call.result}
                      </pre>
                    </div>
                  )}
                </div>
              </details>
            ))}
          </div>
        </section>
      )}

      {hasQueryFlow && <StepRail steps={message.steps} />}
      {hasQueryFlow && message.result !== undefined && (
        <ResultTable data={message.result} />
      )}

      {message.resultTruncated && (
        <p className="mt-2 text-[12px] text-ink/55">
          结果已达到展示上限，缩小筛选范围可以拿到更完整的明细。
        </p>
      )}
    </article>
  );
}
