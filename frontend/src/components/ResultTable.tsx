/**
 * 查询结果表格
 *
 * 数字右对齐并等宽，表头吸顶，行只用发丝线分隔。
 */
import { TableProperties } from "lucide-react";

function normalizeRows(data: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(data)) {
    return data.map((item, index) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? (item as Record<string, unknown>)
        : { 序号: index + 1, 值: item },
    );
  }

  if (data && typeof data === "object") {
    return [data as Record<string, unknown>];
  }

  return [{ 值: data ?? "" }];
}

function formatCell(value: unknown, numeric = false) {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") {
    // 数字统一加千分位，最多两位小数；整数不补 .00
    return numeric
      ? value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })
      : String(value);
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function isNumeric(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "string") return false;
  // 兼容 "128,430,210.00"、"34.6%"、"￥1,200" 这类后端常见格式
  const normalized = value.trim().replace(/[,\s￥¥$%]/g, "");
  return normalized !== "" && /^-?\d+(\.\d+)?$/.test(normalized);
}

export function ResultTable({ data }: { data: unknown }) {
  const rows = normalizeRows(data);
  const columns = Array.from(
    rows.reduce((keys, row) => {
      Object.keys(row).forEach((key) => keys.add(key));
      return keys;
    }, new Set<string>()),
  );

  if (columns.length === 0) return null;

  const numericColumn = new Map<string, boolean>();
  for (const column of columns) {
    const values = rows.map((row) => row[column]).filter((value) => value !== null && value !== undefined);
    numericColumn.set(
      column,
      values.length > 0 && values.every((value) => isNumeric(value)),
    );
  }

  return (
    <section className="mt-5 overflow-hidden rounded-md border border-ink/10">
      <header className="flex items-center justify-between gap-3 border-b border-ink/10 bg-surface px-3.5 py-2.5">
        <span className="inline-flex items-center gap-2 text-[12px] font-medium text-ink/70">
          <TableProperties className="h-3.5 w-3.5 text-ink/50" aria-hidden="true" />
          查询结果
        </span>
        <span className="font-mono text-[11px] tabular-nums text-ink/50">
          {rows.length} 行 · {columns.length} 列
        </span>
      </header>

      <div className="max-h-[420px] overflow-auto">
        <table className="w-full min-w-[520px] border-collapse text-[13px]">
          <thead className="sticky top-0 z-10 bg-[#eeede7]">
            <tr>
              {columns.map((column) => (
                <th
                  key={column}
                  scope="col"
                  className={
                    numericColumn.get(column)
                      ? "whitespace-nowrap border-b border-ink/10 px-3.5 py-2 text-right font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-ink/60"
                      : "whitespace-nowrap border-b border-ink/10 px-3.5 py-2 text-left font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-ink/60"
                  }
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr
                key={rowIndex}
                className="transition-colors hover:bg-ink/[0.025]"
              >
                {columns.map((column) => (
                  <td
                    key={column}
                    className={
                      numericColumn.get(column)
                        ? "whitespace-nowrap border-b border-ink/[0.06] px-3.5 py-2 text-right tabular-nums text-ink/85"
                        : "whitespace-nowrap border-b border-ink/[0.06] px-3.5 py-2 text-ink/75"
                    }
                  >
                    {formatCell(row[column], numericColumn.get(column))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
