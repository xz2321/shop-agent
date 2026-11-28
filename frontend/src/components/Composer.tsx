/**
 * 聊天输入区
 *
 * 一个输入框、一个按钮，没有第二个操作。发送键在流式期间变成停止键。
 */
import { ArrowUp, Square } from "lucide-react";
import { FormEvent, KeyboardEvent } from "react";
import { cn } from "../lib/format";

type ComposerProps = {
  value: string;
  disabled: boolean;
  isStreaming: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
};

export function Composer({
  value,
  disabled,
  isStreaming,
  onChange,
  onSubmit,
  onStop,
}: ComposerProps) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!disabled) onSubmit();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!disabled && !isStreaming) onSubmit();
    }
  };

  return (
    <form
      onSubmit={submit}
      className="shrink-0 bg-parchment px-5 pb-1 pt-3 sm:px-8"
    >
      <div className="mx-auto w-full max-w-[860px]">
        <div className="flex items-end gap-2 rounded-lg border border-ink/15 bg-surface px-3 py-2 shadow-soft transition-colors focus-within:border-moss/50 focus-within:ring-4 focus-within:ring-moss/10">
          <textarea
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={onKeyDown}
            rows={1}
            placeholder="问一个电商数据问题…"
            aria-label="输入问题"
            className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent px-1 py-2 text-[15px] leading-6 text-ink outline-none placeholder:text-ink/50"
          />
          <button
            type={isStreaming ? "button" : "submit"}
            onClick={isStreaming ? onStop : undefined}
            disabled={!isStreaming && disabled}
            className={cn(
              "mb-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-md text-surface transition-all duration-150 ease-out active:scale-[0.96]",
              isStreaming
                ? "bg-tomato hover:bg-tomato/90"
                : "bg-ink hover:bg-soot disabled:cursor-not-allowed disabled:bg-ink/20",
            )}
            title={isStreaming ? "停止" : "发送"}
            aria-label={isStreaming ? "停止" : "发送"}
          >
            {isStreaming ? (
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            ) : (
              <ArrowUp className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="mt-2 flex items-center justify-between px-1 font-mono text-[10px] text-ink/50">
          <span>Enter 发送 · Shift + Enter 换行</span>
          <span className="tabular-nums">{value.trim().length}</span>
        </div>
      </div>
    </form>
  );
}
