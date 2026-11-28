/**
 * 轻量 Markdown 渲染
 *
 * 只覆盖模型实际会输出的几种块：表格、代码块、标题、列表、段落，
 * 行内支持 `代码`、**加粗**、*斜体*、[链接](url)。
 * 全部用 React 元素拼装，不走 dangerouslySetInnerHTML，避免注入。
 */
import { Fragment, type ReactNode } from "react";

type Align = "left" | "center" | "right";

type Block =
  | { kind: "code"; lang: string; code: string }
  | { kind: "table"; header: string[]; align: Align[]; rows: string[][] }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "paragraph"; text: string };

const INLINE_PATTERN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\s]+\))/g;

function renderInline(text: string): ReactNode[] {
  const parts = text.split(INLINE_PATTERN).filter((part) => part !== "");
  return parts.map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={index}
          className="rounded-[3px] bg-ink/[0.06] px-1 py-0.5 font-mono text-[0.88em] text-ink/85"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={index} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return <em key={index}>{part.slice(1, -1)}</em>;
    }
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (link) {
      const href = link[2];
      const safe = /^https?:\/\//i.test(href);
      return safe ? (
        <a
          key={index}
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="underline decoration-ink/30 underline-offset-2 hover:decoration-ink/70"
        >
          {link[1]}
        </a>
      ) : (
        <span key={index}>{link[1]}</span>
      );
    }
    return <Fragment key={index}>{part}</Fragment>;
  });
}

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isSeparator(line: string): boolean {
  return /^\s*\|?[\s:-]*-[\s|:-]*\|?\s*$/.test(line) && line.includes("-");
}

function parseAlign(line: string): Align[] {
  return splitRow(line).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === "") {
      i += 1;
      continue;
    }

    const fence = /^\s*```(\w*)\s*$/.exec(line);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push({ kind: "code", lang: fence[1] ?? "", code: body.join("\n") });
      continue;
    }

    if (
      line.trimStart().startsWith("|") &&
      i + 1 < lines.length &&
      lines[i + 1].includes("-") &&
      isSeparator(lines[i + 1])
    ) {
      const header = splitRow(line);
      const align = parseAlign(lines[i + 1]);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trimStart().startsWith("|")) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push({ kind: "table", header, align, rows });
      continue;
    }

    const heading = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2].trim() });
      i += 1;
      continue;
    }

    const unordered = /^\s*[-*•]\s+(.*)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (unordered || ordered) {
      const isOrdered = Boolean(ordered);
      const items: string[] = [];
      while (i < lines.length) {
        const match = isOrdered
          ? /^\s*\d+[.)]\s+(.*)$/.exec(lines[i])
          : /^\s*[-*•]\s+(.*)$/.exec(lines[i]);
        if (!match) break;
        items.push(match[1]);
        i += 1;
      }
      blocks.push({ kind: "list", ordered: isOrdered, items });
      continue;
    }

    const paragraph: string[] = [];
    while (i < lines.length && lines[i].trim() !== "") {
      const next = lines[i];
      if (
        /^\s*```/.test(next) ||
        /^\s*(#{1,6})\s+/.test(next) ||
        /^\s*[-*•]\s+/.test(next) ||
        /^\s*\d+[.)]\s+/.test(next) ||
        (next.trimStart().startsWith("|") && i + 1 < lines.length && isSeparator(lines[i + 1]))
      ) {
        break;
      }
      paragraph.push(next);
      i += 1;
    }
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    }
  }

  return blocks;
}

const alignClass: Record<Align, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

const headingClass: Record<number, string> = {
  1: "mt-5 text-[18px] font-semibold tracking-tight text-ink",
  2: "mt-5 text-[16px] font-semibold tracking-tight text-ink",
  3: "mt-4 text-[14.5px] font-semibold text-ink",
  4: "mt-4 text-[14px] font-medium text-ink",
  5: "mt-3 text-[13.5px] font-medium text-ink",
  6: "mt-3 text-[13px] font-medium text-ink",
};

export function Markdown({ text }: { text: string }) {
  const blocks = parseBlocks(text);

  return (
    <div className="space-y-3 text-[15px] leading-7 text-ink">
      {blocks.map((block, index) => {
        if (block.kind === "code") {
          return (
            <pre
              key={index}
              className="overflow-x-auto rounded-sm bg-ink/[0.04] p-3 font-mono text-[12px] leading-6 text-ink/85"
            >
              <code>{block.code}</code>
            </pre>
          );
        }

        if (block.kind === "table") {
          return (
            <div key={index} className="overflow-x-auto rounded-sm border border-ink/10">
              <table className="w-full border-collapse text-[12.5px]">
                <thead className="bg-[#eeede7]">
                  <tr>
                    {block.header.map((cell, cellIndex) => (
                      <th
                        key={cellIndex}
                        scope="col"
                        className={`whitespace-nowrap border-b border-ink/10 px-2.5 py-1.5 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-ink/60 ${alignClass[block.align[cellIndex] ?? "left"]}`}
                      >
                        {renderInline(cell)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={rowIndex} className="hover:bg-ink/[0.02]">
                      {block.header.map((_, cellIndex) => (
                        <td
                          key={cellIndex}
                          className={`whitespace-nowrap border-b border-ink/[0.06] px-2.5 py-1.5 text-ink/80 ${alignClass[block.align[cellIndex] ?? "left"]}`}
                        >
                          {renderInline(row[cellIndex] ?? "")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        if (block.kind === "heading") {
          const Tag = `h${Math.min(block.level, 6)}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
          return (
            <Tag key={index} className={headingClass[block.level] ?? headingClass[6]}>
              {renderInline(block.text)}
            </Tag>
          );
        }

        if (block.kind === "list") {
          const ListTag = block.ordered ? "ol" : "ul";
          return (
            <ListTag
              key={index}
              className={`space-y-1 pl-5 ${block.ordered ? "list-decimal" : "list-disc"}`}
            >
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex} className="pl-1 marker:text-ink/30">
                  {renderInline(item)}
                </li>
              ))}
            </ListTag>
          );
        }

        return (
          <p key={index} className="whitespace-pre-wrap">
            {renderInline(block.text)}
          </p>
        );
      })}
    </div>
  );
}
