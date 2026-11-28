/**
 * 首页空状态
 *
 * 第一屏说清三件事：这是什么、它怎么跑（真实管线）、从哪个问题开始。
 * 右侧管线图对应 app/agent/graph.py 的真实节点，不是装饰插画。
 */
import { ArrowUpRight } from "lucide-react";

type EmptyStateProps = {
  examples: string[];
  onUseExample: (example: string) => void;
};

// 全部来自项目本身的真实能力，不编造数据
const facts = [
  { label: "召回", value: "3 路" },
  { label: "图节点", value: "14 个" },
  { label: "SQL 自动修正", value: "2 次" },
  { label: "返回", value: "SSE 流式" },
];

const stages = [
  { label: "问题进入", meta: "intent · keywords" },
  { label: "三路召回", meta: "field / metric / value", lanes: true },
  { label: "合并与过滤", meta: "补齐主外键 · LLM 裁剪" },
  { label: "SQL 生成", meta: "yaml 上下文 · temperature 0" },
  { label: "校验与修正", meta: "explain · 最多 2 次" },
  { label: "执行", meta: "mysql · sse result" },
];

const lanes = [
  { name: "字段", source: "Qdrant" },
  { name: "指标", source: "Qdrant" },
  { name: "取值", source: "ES" },
];

export function EmptyState({ examples, onUseExample }: EmptyStateProps) {
  return (
    <div className="fade-up mx-auto grid w-full max-w-[1080px] gap-12 px-5 py-12 sm:px-8 sm:py-16 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start lg:gap-16 lg:py-20">
      <div>
        <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-moss">
          shopkeeper agent · nl2sql
        </p>

        <h1 className="mt-4 text-[38px] font-semibold leading-[1.05] tracking-[-0.025em] text-ink sm:text-[48px]">
          电商问数
        </h1>

        <p className="mt-5 max-w-[40ch] text-[15.5px] leading-7 text-ink/70">
          用中文问一句，Agent 先检索字段、指标和真实取值，再生成并校验 SQL，最后把结果表直接给你。
        </p>

        <dl className="mt-8 grid grid-cols-2 gap-px overflow-hidden rounded-md border border-ink/10 bg-ink/10 sm:grid-cols-4">
          {facts.map((fact) => (
            <div key={fact.label} className="bg-parchment px-4 py-3.5">
              <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ink/60">
                {fact.label}
              </dt>
              <dd className="mt-1 text-[15px] font-semibold tracking-tight text-ink">
                {fact.value}
              </dd>
            </div>
          ))}
        </dl>

        <div className="mt-10 flex items-baseline justify-between border-b border-ink/10 pb-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink/60">
            试着问这些
          </span>
          <span className="font-mono text-[10px] tabular-nums text-ink/50">
            {String(examples.length).padStart(2, "0")}
          </span>
        </div>

        <ul>
          {examples.map((example, index) => (
            <li key={example}>
              <button
                type="button"
                onClick={() => onUseExample(example)}
                className="group flex w-full items-center gap-4 border-b border-ink/[0.07] px-1 py-4 text-left transition-colors hover:bg-ink/[0.03] focus-visible:bg-ink/[0.03]"
              >
                <span className="w-6 shrink-0 font-mono text-[11px] tabular-nums text-ink/50">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span className="flex-1 text-[15px] leading-6 text-ink/85 transition-colors group-hover:text-ink">
                  {example}
                </span>
                <ArrowUpRight
                  className="h-4 w-4 shrink-0 translate-y-px text-ink/25 transition-all duration-200 ease-out group-hover:-translate-y-0.5 group-hover:text-ink/60"
                  aria-hidden="true"
                />
              </button>
            </li>
          ))}
        </ul>
      </div>

      <aside className="rounded-md border border-ink/10 bg-surface p-5 lg:sticky lg:top-8">
        <div className="flex items-center justify-between border-b border-ink/10 pb-2.5">
          <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-ink/60">
            一次问数怎么跑
          </span>
          <span className="h-1.5 w-1.5 rounded-full bg-moss" aria-hidden="true" />
        </div>

        <ol className="mt-4 space-y-3.5 border-l border-ink/10 pl-4">
          {stages.map((stage, index) => (
            <li key={stage.label} className="relative">
              <span
                className="absolute -left-[21px] top-1.5 h-1.5 w-1.5 rounded-full bg-ink/30"
                aria-hidden="true"
              />
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-[10px] tabular-nums text-ink/45">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span className="text-[13px] font-medium tracking-tight text-ink">
                  {stage.label}
                </span>
              </div>
              <div className="mt-0.5 pl-6 font-mono text-[10px] uppercase tracking-[0.1em] text-ink/50">
                {stage.meta}
              </div>
              {stage.lanes && (
                <div className="mt-2 space-y-1 pl-6">
                  {lanes.map((lane) => (
                    <div
                      key={lane.name}
                      className="flex items-center justify-between rounded-sm border border-ink/10 px-2 py-1"
                    >
                      <span className="text-[11px] text-ink/70">{lane.name}</span>
                      <span className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-ink/50">
                        {lane.source}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ol>

        <p className="mt-4 border-t border-ink/10 pt-3 text-[11px] leading-5 text-ink/55">
          上下文不足时不会硬编 SQL，而是直接告诉你缺哪张表或哪个指标。
        </p>
      </aside>
    </div>
  );
}
