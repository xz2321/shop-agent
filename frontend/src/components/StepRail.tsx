/**
 * 执行流程
 *
 * 用紧凑的纵向时间线替代原来 920px 高的 SVG 图：
 * 每一步一行，状态用图标和右对齐标签表达，运行中自动展开、结束后自动收起。
 */
import { Check, Circle, LoaderCircle, X } from "lucide-react";
import { cn } from "../lib/format";
import type { ProgressStatus, StepState } from "../types/agent";

const statusLabel: Record<ProgressStatus, string> = {
  running: "进行中",
  retrying: "重试中",
  success: "完成",
  error: "失败",
};

function StatusIcon({ status }: { status: ProgressStatus }) {
  if (status === "running" || status === "retrying") {
    return (
      <LoaderCircle
        className="h-3.5 w-3.5 animate-spin text-brass"
        aria-hidden="true"
      />
    );
  }
  if (status === "success") {
    return <Check className="h-3.5 w-3.5 text-moss" aria-hidden="true" />;
  }
  if (status === "error") {
    return <X className="h-3.5 w-3.5 text-tomato" aria-hidden="true" />;
  }
  return <Circle className="h-3.5 w-3.5 text-ink/25" aria-hidden="true" />;
}

function formatDuration(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function StepRail({ steps = [] }: { steps?: StepState[] }) {
  if (steps.length === 0) return null;

  const done = steps.filter((step) => step.status === "success").length;
  const active = steps.find(
    (step) => step.status === "running" || step.status === "retrying",
  );
  const failed = steps.find((step) => step.status === "error");
  const startedAt = Math.min(...steps.map((step) => step.updatedAt));
  const endedAt = Math.max(...steps.map((step) => step.updatedAt));
  const duration = !active ? formatDuration(endedAt - startedAt) : null;

  return (
    <details
      className="group mt-5 overflow-hidden rounded-md border border-ink/10 bg-surface/70"
      open={Boolean(active) || undefined}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2.5 px-3.5 py-2.5 text-[12px] text-ink/70 transition-colors hover:bg-ink/[0.03]">
        <span
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            failed ? "bg-tomato" : active ? "bg-brass" : "bg-moss",
          )}
          aria-hidden="true"
        />
        <span className="font-medium">执行流程</span>
        <span className="font-mono text-[11px] text-ink/55">
          {done}/{steps.length}
          {active ? ` · ${active.step}` : ""}
          {duration ? ` · ${duration}` : ""}
        </span>
        <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.12em] text-ink/50 transition-colors group-open:text-ink/60">
          展开
        </span>
      </summary>

      <ol className="border-t border-ink/10 px-3.5 py-2">
        {steps.map((step, index) => (
          <li
            key={`${step.step}-${index}`}
            className="flex items-center gap-3 py-1.5"
          >
            <span className="w-5 shrink-0 font-mono text-[10px] tabular-nums text-ink/45">
              {String(index + 1).padStart(2, "0")}
            </span>
            <StatusIcon status={step.status} />
            <span
              className={cn(
                "flex-1 truncate text-[13px]",
                step.status === "error" ? "text-tomato" : "text-ink/75",
              )}
            >
              {step.step}
            </span>
            <span className="shrink-0 font-mono text-[10px] uppercase tracking-[0.1em] text-ink/50">
              {statusLabel[step.status] ?? step.status}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}
