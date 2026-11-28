import { ArrowLeft, Check, ChevronDown, Database, FileSpreadsheet, LoaderCircle, Pencil, Plus, Trash2, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type ColumnDraft = {
  name: string;
  sourceName: string;
  type: string;
  role: string;
  role_reviewed?: boolean;
  encoding_reviewed?: boolean;
  sync: boolean;
  description: string;
  aliases: string[];
};

type TableDraft = {
  name: string;
  sheet: string;
  role: string;
  description: string;
  rows: number;
  columns: ColumnDraft[];
  selected?: boolean;
};

type MetricDraft = {
  source?: 'llm' | 'rule' | 'manual' | 'unknown';
  edited?: boolean;
  name: string;
  description: string;
  aliases: string[];
  relevant_columns: string[];
};

type DraftContent = {
  filename: string;
  knowledge_base_id?: string;
  knowledge_base_name?: string;
  tables: TableDraft[];
  metrics: MetricDraft[];
};

type DraftState = DraftContent & { draft_id: string | null };

type DraftListItem = DraftContent & { id: string };

type Props = {
  open: boolean;
  onClose: () => void;
  onImported?: () => void;
};

type ImportJob = { id: string; filename: string; status: string; stage: string; processed: number; total: number | null; error?: string; draft_id?: string };

function splitAliases(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

const ROLE_ORDER = ["primary_key", "foreign_key", "dimension", "measure"] as const;

const ROLE_LABEL: Record<string, string> = {
  primary_key: "主键",
  foreign_key: "外键",
  dimension: "维度 / 标识",
  measure: "度量",
  other: "其他",
};

function groupColumns(columns: ColumnDraft[]): Array<[string, ColumnDraft[]]> {
  const buckets = new Map<string, ColumnDraft[]>();
  for (const column of columns) {
    const key = (ROLE_ORDER as readonly string[]).includes(column.role) ? column.role : "other";
    const bucket = buckets.get(key);
    if (bucket) bucket.push(column);
    else buckets.set(key, [column]);
  }
  return [...ROLE_ORDER, "other"]
    .filter((role) => buckets.has(role))
    .map((role) => [role, buckets.get(role) as ColumnDraft[]]);
}

function ColumnRow({ column, tableName, onUpdate }: {
  column: ColumnDraft;
  tableName: string;
  onUpdate: (tableName: string, columnName: string, patch: Partial<ColumnDraft>) => void;
}) {
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-medium text-ink">{column.sourceName}</span>
        <span className="rounded-sm bg-ink/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-ink/50">
          {column.type}
        </span>
        <select
          aria-label={`${column.sourceName} 字段角色`}
          value={column.role}
          onChange={(event) => onUpdate(tableName, column.name, { role: event.target.value })}
          className="ml-auto rounded-sm border border-ink/15 bg-white px-1.5 py-1 text-[11.5px] text-ink/75 outline-none focus:border-moss/50"
        >
          <option value="dimension">维度 / 标识</option>
          <option value="measure">度量（可计算）</option>
          <option value="primary_key">主键（全表唯一）</option>
          <option value="foreign_key">外键</option>
        </select>
      </div>

      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-[11px] text-ink/50">字段描述</span>
          <input
            value={column.description}
            onChange={(event) => onUpdate(tableName, column.name, { description: event.target.value })}
            className="w-full rounded-sm border border-ink/15 bg-white px-2 py-1 text-[12.5px] text-ink/80 outline-none focus:border-moss/50"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[11px] text-ink/50">别名（用逗号分隔）</span>
          <input
            value={column.aliases.join(", ")}
            onChange={(event) => onUpdate(tableName, column.name, { aliases: splitAliases(event.target.value) })}
            className="w-full rounded-sm border border-ink/15 bg-white px-2 py-1 text-[12.5px] text-ink/80 outline-none focus:border-moss/50"
          />
        </label>
      </div>

      {/behavior|行为类型|行为编码/i.test(column.sourceName || column.name) && (
        <label className="mt-2 flex items-start gap-2 text-[11.5px] leading-5 text-ink/60">
          <input
            type="checkbox"
            checked={column.encoding_reviewed ?? false}
            onChange={(event) => onUpdate(tableName, column.name, { encoding_reviewed: event.target.checked })}
            className="mt-0.5 accent-[#186a4c]"
          />
          已核对上方描述中的编码含义；无法确认时已填写“编码含义未知”
        </label>
      )}
    </li>
  );
}

export function DatasetUploadDialog({ open, onClose, onImported }: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [jobs, setJobs] = useState<ImportJob[]>([]);
  const [jobsError, setJobsError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [drafts, setDrafts] = useState<DraftListItem[]>([]);
  const [loadingDrafts, setLoadingDrafts] = useState(false);
  const [datasets, setDatasets] = useState<Array<{ name: string; description?: string }>>([]);
  const [knowledgeBases, setKnowledgeBases] = useState<Array<{ id: string; name: string; tables: string[] }>>([]);
  const [page, setPage] = useState<"library" | "detail" | "create" | "import">("library");
  const [activeKnowledgeBaseId, setActiveKnowledgeBaseId] = useState("");
  const [uploadTargetKnowledgeBaseId, setUploadTargetKnowledgeBaseId] = useState<string | null>(null);
  const [pendingKnowledgeBaseId, setPendingKnowledgeBaseId] = useState<string | null>(null);
  const [newKnowledgeBaseName, setNewKnowledgeBaseName] = useState("");
  const [editingKnowledgeBaseName, setEditingKnowledgeBaseName] = useState(false);
  const [renamedKnowledgeBaseName, setRenamedKnowledgeBaseName] = useState("");
  const [renamingKnowledgeBase, setRenamingKnowledgeBase] = useState(false);
  const activeKnowledgeBase = knowledgeBases.find((base) => base.id === activeKnowledgeBaseId);

  const loadDrafts = async () => {
    setLoadingDrafts(true);
    try {
      const response = await fetch("/api/datasets/drafts");
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "加载草稿失败");
      setDrafts(payload as DraftListItem[]);
    } catch {
      setDrafts([]);
    } finally {
      setLoadingDrafts(false);
    }
  };

  const loadDatasets = async () => {
    try {
      const response = await fetch("/api/datasets");
      const payload = await response.json();
      if (response.ok) {
        setDatasets(payload as Array<{ name: string; description?: string }>);
      }
    } catch {
      setDatasets([]);
    }
  };

  const loadKnowledgeBases = async () => {
    try {
      const response = await fetch("/api/datasets/knowledge-bases");
      const payload = await response.json();
      if (response.ok) setKnowledgeBases(payload as Array<{ id: string; name: string; tables: string[] }>);
    } catch {
      setKnowledgeBases([]);
    }
  };

  const loadTableMeta = async (tableName: string) => {
    setError(null);
    try {
      const response = await fetch(`/api/datasets/${encodeURIComponent(tableName)}/meta`);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "加载元数据失败");
      setDraft({ draft_id: null, ...(payload as DraftContent), tables: (payload.tables ?? []).map((table: TableDraft) => ({ ...table, selected: true })) });
      setConfirmed(false);
      setPage("import");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const removeTable = async (tableName: string) => {
    if (!window.confirm(`确定删除数据集「${tableName}」的元数据吗？数仓中的业务数据不会被删除。`)) return;
    setError(null);
    try {
      const response = await fetch(`/api/datasets/${encodeURIComponent(tableName)}`, { method: "DELETE" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || "删除失败");
      setDatasets((current) => current.filter((dataset) => dataset.name !== tableName));
      void loadKnowledgeBases();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  useEffect(() => {
    if (open) {
      void loadDrafts();
      void loadDatasets();
      void loadKnowledgeBases();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch('/api/datasets/jobs');
        if (!response.ok) throw new Error('任务进度暂时不可用，将自动重试');
        const payload = await response.json() as ImportJob[];
        if (active) { setJobs(payload); setJobsError(''); }
      } catch {
        if (active) setJobsError('暂时无法获取进度，导入任务不会因页面断线而取消');
      } finally {
        if (active) timer = setTimeout(poll, 2000);
      }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [open]);

  const openJob = async (job: ImportJob) => {
    try {
      const response = await fetch(`/api/datasets/drafts/${job.draft_id}`);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || '无法读取草稿');
      setDraft({
        ...payload,
        ...(pendingKnowledgeBaseId ? {
          knowledge_base_id: pendingKnowledgeBaseId,
          knowledge_base_name: newKnowledgeBaseName.trim(),
        } : uploadTargetKnowledgeBaseId ? {
          knowledge_base_id: uploadTargetKnowledgeBaseId,
          knowledge_base_name: knowledgeBases.find((base) => base.id === uploadTargetKnowledgeBaseId)?.name,
        } : {}),
        tables: (payload.tables ?? []).map((table: TableDraft) => ({ ...table, selected: true })),
      });
      setPage("import"); setConfirmed(false); setError(null);
    } catch (reason) {
      if (reason instanceof Error && reason.message.includes('草稿不存在')) {
        setJobs((current) => current.filter((item) => item.id !== job.id));
      }
      setError(String(reason));
    }
  };

  const retryJob = async (job: ImportJob) => {
    try {
      const response = await fetch(`/api/datasets/jobs/${job.id}/retry`, { method: 'POST' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.detail || '重试失败');
      setJobs((current) => current.map((item) => item.id === job.id ? payload : item));
    } catch (reason) { setError(String(reason)); }
  };

  const renameKnowledgeBase = async () => {
    if (!activeKnowledgeBase || renamingKnowledgeBase) return;
    const name = renamedKnowledgeBaseName.trim();
    if (!name) { setError("知识库名称不能为空"); return; }
    if (knowledgeBases.some((base) => base.id !== activeKnowledgeBase.id && base.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setError("该名称已被其他知识库使用，请换一个名称");
      return;
    }
    setRenamingKnowledgeBase(true);
    setError(null);
    try {
      const response = await fetch(`/api/datasets/knowledge-bases/${encodeURIComponent(activeKnowledgeBase.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.detail || "重命名失败");
      setKnowledgeBases((current) => current.map((base) => base.id === activeKnowledgeBase.id ? { ...base, name } : base));
      setEditingKnowledgeBaseName(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setRenamingKnowledgeBase(false);
    }
  };

  if (!open) return null;

  const duplicateNewKnowledgeBaseName = Boolean(newKnowledgeBaseName.trim()) && knowledgeBases.some(
    (base) => base.name.trim().toLocaleLowerCase() === newKnowledgeBaseName.trim().toLocaleLowerCase(),
  );

  const reset = () => {
    setFile(null);
    setDraft(null);
    setConfirmed(false);
    setError(null);
    setUploading(false);
    setConfirming(false);
    setPage(uploadTargetKnowledgeBaseId ? "detail" : pendingKnowledgeBaseId ? "create" : "library");
  };

  const loadDraft = (item: DraftListItem) => {
    setDraft({
      draft_id: item.id,
      filename: item.filename,
      knowledge_base_id: pendingKnowledgeBaseId ?? uploadTargetKnowledgeBaseId ?? item.knowledge_base_id ?? `excel_${item.id}`,
      knowledge_base_name: pendingKnowledgeBaseId
        ? newKnowledgeBaseName.trim()
        : uploadTargetKnowledgeBaseId
        ? knowledgeBases.find((base) => base.id === uploadTargetKnowledgeBaseId)?.name
        : item.knowledge_base_name ?? item.filename.replace(/\.[^.]+$/, ""),
      tables: item.tables.map((table) => ({ ...table, selected: true })),
      metrics: item.metrics,
    });
    setConfirmed(false);
    setError(null);
    setPage("import");
  };

  const removeDraft = async (id: string) => {
    try {
      const response = await fetch(`/api/datasets/drafts/${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error('删除草稿失败');
      setDrafts((current) => current.filter((item) => item.id !== id));
      setJobs((current) => current.filter((item) => item.id !== id));
      setDraft((current) => current?.draft_id === id ? null : current);
      setError(null);
    } catch {
      setError('删除草稿失败，请稍后重试');
    }
  };

  const upload = async () => {
    if (!file || uploading) return;
    setUploading(true);
    setUploadPercent(0);
    setError(null);
    setDraft(null);
    setConfirmed(false);
    try {
      const form = new FormData();
      form.append("file", file);
      const payload = await new Promise<ImportJob>((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open('POST', '/api/datasets/upload');
        request.upload.onprogress = (event) => { if (event.lengthComputable) setUploadPercent(Math.round(event.loaded / event.total * 100)); };
        request.onerror = () => reject(new Error('连接中断，请先查看导入任务列表，确认是否已接收文件'));
        request.onload = () => {
          try {
            const result = JSON.parse(request.responseText);
            if (request.status >= 400) reject(new Error(result.detail || '上传失败'));
            else resolve(result);
          } catch { reject(new Error('上传响应无法解析，请检查任务列表')); }
        };
        request.send(form);
      });
      setJobs((current) => [payload, ...current.filter((item) => item.id !== payload.id)]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setUploading(false);
    }
  };

  const updateTableDescription = (tableName: string, description: string) => {
    setDraft((current) =>
      current
        ? {
          ...current,
          tables: current.tables.map((table) =>
            table.name === tableName ? { ...table, description } : table,
          ),
        }
        : current,
    );
  };

  const updateTableSelected = (tableName: string, selected: boolean) => {
    setDraft((current) => current ? {
      ...current,
      tables: current.tables.map((table) => table.name === tableName ? { ...table, selected } : table),
    } : current);
  };

  const updateColumn = (tableName: string, columnName: string, patch: Partial<ColumnDraft>) => {
    setDraft((current) =>
      current
        ? {
          ...current,
          tables: current.tables.map((table) =>
            table.name === tableName
              ? {
                ...table,
                columns: table.columns.map((column) =>
                  column.name === columnName ? { ...column, ...patch, role_reviewed: true } : column,
                ),
              }
              : table,
          ),
        }
        : current,
    );
  };

  const updateMetric = (index: number, patch: Partial<MetricDraft>) => {
    setDraft((current) =>
      current
        ? {
          ...current,
          metrics: current.metrics.map((metric, metricIndex) =>
            metricIndex === index ? { ...metric, ...patch, edited: true } : metric,
          ),
        }
        : current,
    );
  };

  const removeMetric = (index: number) => {
    setDraft((current) =>
      current
        ? {
          ...current,
          metrics: current.metrics.filter((_, metricIndex) => metricIndex !== index),
        }
        : current,
    );
  };

  const confirm = async () => {
    if (!draft || confirming) return;
    const selectedTables = draft.tables.filter((table) => table.selected !== false);
    if (selectedTables.length === 0) {
      setError("请至少选择一张表加入知识库");
      return;
    }
    const selectedColumns = new Set(selectedTables.flatMap((table) => table.columns.map((column) => `${table.name}.${column.name}`)));
    const validMetrics = draft.metrics.filter((metric) =>
      metric.relevant_columns.length > 0 && metric.relevant_columns.every((column) => selectedColumns.has(column)),
    );
    const knowledgeBaseId = draft.knowledge_base_id || `excel_${draft.draft_id || crypto.randomUUID()}`;
    const selectedBase = knowledgeBases.find((base) => base.id === knowledgeBaseId);
    const knowledgeBaseName = selectedBase?.name || draft.knowledge_base_name?.trim() || draft.filename.replace(/\.[^.]+$/, "");
    setConfirming(true);
    setError(null);
    try {
      const payload = {
        draft_id: draft.draft_id,
        knowledge_base_id: knowledgeBaseId,
        knowledge_base_name: knowledgeBaseName,
        tables: selectedTables.map((table) => ({
          name: table.name,
          role: table.role,
          description: table.description,
          sheet: table.sheet,
          rows: table.rows,
          columns: table.columns.map((column) => ({
            name: column.name,
            role: column.role,
            description: column.description,
            aliases: column.aliases,
            sync: column.sync,
            sourceName: column.sourceName,
            type: column.type,
            role_reviewed: true,
            encoding_reviewed: column.encoding_reviewed ?? false,
          })),
        })),
        metrics: validMetrics,
      };
      const response = await fetch("/api/datasets/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(Array.isArray(result.detail) ? result.detail.map((item: { msg: string }) => item.msg).join('；') : result.detail || `建立知识库失败：HTTP ${response.status}`);
      setConfirmed(true);
      void loadDatasets();
      void loadKnowledgeBases();
      onImported?.();
      setActiveKnowledgeBaseId(knowledgeBaseId);
      setUploadTargetKnowledgeBaseId(null);
      setPendingKnowledgeBaseId(null);
      setDraft(null);
      setPage("detail");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4 backdrop-blur-[2px]">
      <section className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-lg border border-ink/10 bg-surface shadow-panel">
        <header className="flex items-center justify-between border-b border-ink/10 px-5 py-4">
          <div>
            <h2 className="text-[16px] font-semibold tracking-tight text-ink">{page === "library" ? "知识库管理" : page === "detail" ? activeKnowledgeBase?.name ?? "知识库详情" : page === "create" ? "新建知识库" : draft ? "审核导入内容" : pendingKnowledgeBaseId ? "上传知识库文件" : "添加数据表"}</h2>
            <p className="mt-1 text-[12px] leading-5 text-ink/55">
              {page === "library" ? "查看已有知识库，或新建知识库并导入数据表" : page === "detail" ? `${activeKnowledgeBase?.tables.length ?? 0} 张表 · 可继续向此知识库添加 Excel 工作表` : page === "create" ? "先设置知识库名称，再选择 Excel 文件" : draft ? "核对并校正自动生成的元数据，确认后写入所选知识库" : "首行为字段名，支持 .xlsx，最大 100 MB"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {page !== "library" && !draft && <button type="button" onClick={() => { if (page === "create") { setPendingKnowledgeBaseId(null); setNewKnowledgeBaseName(""); } setPage(page === "import" ? uploadTargetKnowledgeBaseId ? "detail" : pendingKnowledgeBaseId ? "create" : "library" : "library"); setError(null); }} className="inline-flex items-center gap-1 rounded-sm px-2 py-1 text-[12.5px] text-ink/60 hover:bg-ink/5"><ArrowLeft className="h-4 w-4" />返回</button>}
            <button type="button" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-sm text-ink/50 transition-colors hover:bg-ink/5 hover:text-ink" aria-label="关闭"><X className="h-4 w-4" /></button>
          </div>
        </header>

        <div className="space-y-4 p-5">
          {page === "library" && !draft && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div><h3 className="font-semibold text-ink">已建立的知识库</h3><p className="mt-1 text-xs text-ink/60">每个知识库可以包含多张相关数据表</p></div>
                <button type="button" onClick={() => { setUploadTargetKnowledgeBaseId(null); setPendingKnowledgeBaseId(`kb_${crypto.randomUUID()}`); setNewKnowledgeBaseName(""); setFile(null); setError(null); setPage("create"); }} className="inline-flex items-center gap-2 rounded-sm bg-ink px-3 py-2 text-[13px] font-medium text-parchment transition-colors hover:bg-soot"><Plus className="h-4 w-4" />新建知识库</button>
              </div>
              {knowledgeBases.length === 0 ? <div className="border border-dashed border-ink/20 p-8 text-center text-sm text-ink/60 rounded-sm">还没有知识库，点击“新建知识库”开始。</div> : <div className="grid gap-3 sm:grid-cols-2">{knowledgeBases.map((base) => <button key={base.id} type="button" onClick={() => { setPendingKnowledgeBaseId(null); setUploadTargetKnowledgeBaseId(null); setActiveKnowledgeBaseId(base.id); setPage("detail"); }} className="group rounded-sm border border-ink/10 bg-surface p-4 text-left transition hover:border-moss/50 hover:bg-moss/5"><div className="flex items-start justify-between"><div className="flex items-center gap-2"><Database className="h-5 w-5 text-moss" /><span className="font-semibold text-ink">{base.name}</span></div><span className="text-xs text-ink/55">进入 →</span></div><div className="mt-3 text-sm text-ink/60">{base.tables.length} 张数据表</div><div className="mt-2 line-clamp-2 text-xs text-ink/55">{base.tables.join("、") || "暂无数据表"}</div></button>)}</div>}
              {!loadingDrafts && drafts.length > 0 && <div className="rounded-sm border border-ink/10 bg-surface/60"><div className="border-b border-ink/10 px-3 py-2 text-[12px] font-medium text-ink/60">待审核导入</div>{drafts.map((item) => <button key={item.id} type="button" onClick={() => loadDraft(item)} className="block w-full border-b border-ink/5 px-3 py-2 text-left text-sm hover:bg-moss/5">{item.filename} · {item.tables.map((table) => table.sheet).join("、")}</button>)}</div>}
            </div>
          )}

          {page === "detail" && !draft && activeKnowledgeBase && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border border-moss/20 bg-moss/5 p-4"><div className="min-w-0 flex-1">{editingKnowledgeBaseName ? <div className="flex gap-2"><input autoFocus value={renamedKnowledgeBaseName} onChange={(event) => setRenamedKnowledgeBaseName(event.target.value)} maxLength={128} className="min-w-0 flex-1 rounded-sm border border-ink/15 bg-white px-2 py-1 text-[12.5px] font-medium text-ink outline-none focus:border-moss/50" /><button type="button" disabled={renamingKnowledgeBase} onClick={() => void renameKnowledgeBase()} className="inline-flex items-center gap-1 bg-ink px-2 py-1 text-xs text-parchment disabled:opacity-50"><Check className="h-3.5 w-3.5" />保存</button><button type="button" onClick={() => { setEditingKnowledgeBaseName(false); setError(null); }} className="px-2 py-1 text-xs text-ink/60">取消</button></div> : <div className="flex items-center gap-2"><div className="font-semibold text-ink">{activeKnowledgeBase.name}</div><button type="button" title="修改知识库名称" aria-label="修改知识库名称" onClick={() => { setRenamedKnowledgeBaseName(activeKnowledgeBase.name); setEditingKnowledgeBaseName(true); setError(null); }} className="rounded p-1 text-ink/55 hover:bg-white/70 hover:text-ink"><Pencil className="h-3.5 w-3.5" /></button></div>}<div className="mt-1 text-xs text-ink/55">知识库编号：{activeKnowledgeBase.id}</div></div><button type="button" onClick={() => { setPendingKnowledgeBaseId(null); setUploadTargetKnowledgeBaseId(activeKnowledgeBase.id); setFile(null); setError(null); setPage("import"); }} className="inline-flex shrink-0 items-center gap-2 rounded-sm bg-moss px-3 py-2 text-[13px] font-medium text-white transition-colors hover:bg-moss/90"><Plus className="h-4 w-4" />添加表</button></div>
              <div className="rounded-sm border border-ink/10 bg-surface/60"><div className="border-b border-ink/10 px-4 py-2.5 text-[12px] font-medium text-ink/60">数据表（{activeKnowledgeBase.tables.length}）</div>{activeKnowledgeBase.tables.map((tableName) => { const table = datasets.find((item) => item.name === tableName); return <div key={tableName} className="flex items-center gap-3 border-b border-ink/5 px-4 py-3 last:border-0"><button type="button" onClick={() => void loadTableMeta(tableName)} className="flex-1 text-left"><div className="font-medium text-ink">{tableName}</div>{table?.description && <div className="mt-1 text-xs text-ink/60">{table.description}</div>}<div className="mt-1 text-xs text-moss">查看或编辑表字段与指标 →</div></button><button type="button" onClick={() => void removeTable(tableName)} className="rounded-sm p-2 text-tomato hover:bg-tomato/10" aria-label={`删除 ${tableName} 的元数据`}><Trash2 className="h-4 w-4" /></button></div>; })}</div>
            </div>
          )}

          {page === "create" && !draft && (
            <div className="space-y-4 rounded-sm border border-ink/10 bg-surface/70 p-5">
              <label className="block text-sm font-medium text-ink">知识库名称<input autoFocus value={newKnowledgeBaseName} onChange={(event) => { setNewKnowledgeBaseName(event.target.value); setError(null); }} placeholder="例如：电商销售数据" maxLength={128} className="mt-2 w-full border border-ink/15 bg-white px-3 py-2 text-sm" /></label>
              {duplicateNewKnowledgeBaseName && <p role="alert" className="text-sm text-tomato">已有同名知识库，请修改名称后继续。</p>}
              <p className="text-xs text-ink/60">下一步选择 Excel 文件。文件中的每个工作表可以分别勾选，选中的表会一起加入这个知识库。</p>
              <div className="flex justify-end"><button type="button" disabled={!newKnowledgeBaseName.trim() || duplicateNewKnowledgeBaseName} onClick={() => { setError(null); setFile(null); setPage("import"); }} className="rounded-sm bg-ink px-4 py-2 text-[13px] font-medium text-parchment transition-colors hover:bg-soot disabled:cursor-not-allowed disabled:opacity-35">下一步：选择文件</button></div>
            </div>
          )}

          {page === "import" && !draft && (
            <>
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="flex min-h-32 w-full flex-col items-center justify-center border border-dashed border-moss/45 bg-moss/5 px-4 text-center transition hover:bg-moss/10"
              >
                <FileSpreadsheet className="mb-3 h-7 w-7 text-moss" />
                <span className="text-sm font-semibold">{file ? file.name : "选择 Excel 文件"}</span>
                <span className="mt-1 text-xs text-ink/55">每个工作表将导入为一张数据表</span>
              </button>
              <input
                ref={inputRef}
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="hidden"
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  setError(null);
                }}
              />

              {loadingDrafts && <div className="text-xs text-ink/55">正在加载草稿…</div>}
              {uploading && <div role="status">文件上传：{uploadPercent}%<progress className="w-full" value={uploadPercent} max={100} /></div>}
              {jobsError && <div role="status" className="text-sm text-tomato">{jobsError}</div>}
              {jobs.length > 0 && <section className="rounded-sm border border-ink/15 p-3"><h3 className="text-sm font-semibold">导入任务（刷新后可继续查看）</h3>{jobs.map((job) => <div key={job.id} className="border-t border-ink/10 py-3 text-sm">
                <div>{job.filename} · {job.stage}</div>
                {job.total != null && <div>{job.processed.toLocaleString()} / {job.total.toLocaleString()} 行已处理</div>}
                {['queued', 'running'].includes(job.status) && <progress className="w-full" max={job.total || 100} value={job.stage === '写入数据库' ? job.processed : undefined} />}
                {job.error && <div className="break-words text-tomato">{job.error}</div>}
                {['failed', 'interrupted'].includes(job.status) && <button type="button" className="mt-2 underline" onClick={() => void retryJob(job)}>清理并重新导入（无需重传文件）</button>}
                {job.status === 'completed' && <button type="button" className="mt-2 underline" onClick={() => void openJob(job)}>打开草稿审核</button>}
              </div>)}</section>}

              {!loadingDrafts && drafts.length > 0 && (
                <div className="rounded-sm border border-ink/10 bg-surface/60">
                  <div className="border-b border-ink/10 px-3 py-2 text-[12px] font-medium text-ink/60 text-ink">已有草稿（点击继续审核）</div>
                  <div className="divide-y divide-ink/5">
                    {drafts.map((item) => (
                      <div key={item.id} className="flex items-center justify-between px-3 py-2">
                        <button
                          type="button"
                          onClick={() => loadDraft(item)}
                          className="flex-1 text-left"
                        >
                          <div className="text-sm text-ink">{item.filename || "未命名草稿"}</div>
                          <div className="mt-0.5 text-xs text-ink/55">
                            {item.tables.map((table) => table.sheet).join("、")}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => removeDraft(item.id)}
                          className="rounded-sm p-1.5 text-tomato hover:bg-tomato/10"
                          aria-label="删除草稿"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

            </>
          )}

          {error && (
            <div className="rounded-sm border-l-2 border-tomato bg-tomato/[0.06] px-3 py-2 text-[12px] leading-5 text-tomato">
              {error}
            </div>
          )}

          {confirmed && (
            <div className="rounded-sm border-l-2 border-moss bg-moss/[0.06] px-3 py-2.5">
              <div className="text-[12.5px] font-medium text-moss">知识库建立成功</div>
              <p className="mt-0.5 text-[12px] leading-5 text-ink/55">
                元数据已按审核结果写入知识库，可以开始提问了。
              </p>
            </div>
          )}

          {draft && !confirmed && (
            <div className="space-y-5">
              <section className="rounded-md border border-ink/10 px-4 py-3">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="min-w-[220px] flex-1">
                    <span className="mb-1 block font-mono text-[10px] uppercase tracking-[0.12em] text-ink/45">
                      知识库归属
                    </span>
                    <select
                      value={knowledgeBases.some((base) => base.id === draft.knowledge_base_id) ? draft.knowledge_base_id : "__new__"}
                      onChange={(event) => {
                        const base = knowledgeBases.find((item) => item.id === event.target.value);
                        setDraft((current) => current ? {
                          ...current,
                          knowledge_base_id: base?.id ?? `excel_${current.draft_id || crypto.randomUUID()}`,
                          knowledge_base_name: base?.name ?? current.filename.replace(/\.[^.]+$/, ""),
                        } : current);
                      }}
                      className="w-full rounded-sm border border-ink/15 bg-white px-2.5 py-2 text-[12.5px] text-ink/80 outline-none focus:border-moss/50"
                    >
                      <option value="__new__">创建新知识库</option>
                      {knowledgeBases.map((base) => <option key={base.id} value={base.id}>{base.name}（{base.tables.length} 张表）</option>)}
                    </select>
                  </label>
                  {!knowledgeBases.some((base) => base.id === draft.knowledge_base_id) && (
                    <label className="min-w-[220px] flex-1">
                      <span className="mb-1 block font-mono text-[10px] uppercase tracking-[0.12em] text-ink/45">
                        新知识库名称
                      </span>
                      <input
                        value={draft.knowledge_base_name ?? ""}
                        onChange={(event) => setDraft((current) => current ? { ...current, knowledge_base_name: event.target.value } : current)}
                        className="w-full rounded-sm border border-ink/15 bg-white px-2.5 py-2 text-[12.5px] text-ink/80 outline-none focus:border-moss/50"
                      />
                    </label>
                  )}
                </div>
              </section>

              {draft.tables.map((table) => (
                <section key={table.name} className="overflow-hidden rounded-md border border-ink/10">
                  <header className="flex flex-wrap items-center gap-3 border-b border-ink/10 bg-parchment/50 px-4 py-2.5">
                    <label className="flex items-center gap-2 text-[12.5px] font-medium text-ink">
                      <input
                        type="checkbox"
                        checked={table.selected !== false}
                        onChange={(event) => updateTableSelected(table.name, event.target.checked)}
                        className="accent-[#186a4c]"
                      />
                      {table.sheet}
                    </label>
                    <span className="break-all font-mono text-[10.5px] text-ink/45">{table.name}</span>
                    <span className="ml-auto shrink-0 font-mono text-[10.5px] tabular-nums text-ink/45">
                      {table.rows} 行 · {table.columns.length} 列
                    </span>
                  </header>

                  <div className="border-b border-ink/10 px-4 py-3">
                    <label className="block">
                      <span className="mb-1 block text-[11px] text-ink/50">表描述</span>
                      <textarea
                        value={table.description}
                        onChange={(event) => updateTableDescription(table.name, event.target.value)}
                        rows={2}
                        className="w-full resize-y rounded-sm border border-ink/15 bg-white px-2.5 py-1.5 text-[12.5px] leading-5 text-ink/80 outline-none focus:border-moss/50"
                      />
                    </label>
                  </div>

                  <div className="divide-y divide-ink/[0.06]">
                    {groupColumns(table.columns).map(([role, columns]) => (
                      <details key={role} open className="group/role">
                        <summary className="flex cursor-pointer list-none items-center gap-2 bg-parchment/40 px-4 py-2 transition-colors hover:bg-parchment/70">
                          <span className="text-[11.5px] font-medium text-ink/70">
                            {ROLE_LABEL[role] ?? "其他"}
                          </span>
                          <span className="font-mono text-[10px] tabular-nums text-ink/40">
                            {String(columns.length).padStart(2, "0")}
                          </span>
                          <ChevronDown
                            className="ml-auto h-3.5 w-3.5 text-ink/35 transition-transform group-open/role:rotate-180"
                            aria-hidden="true"
                          />
                        </summary>
                        <ul className="divide-y divide-ink/[0.05]">
                          {columns.map((column) => (
                            <ColumnRow
                              key={column.name}
                              tableName={table.name}
                              column={column}
                              onUpdate={updateColumn}
                            />
                          ))}
                        </ul>
                      </details>
                    ))}
                  </div>
                </section>
              ))}

              <section className="overflow-hidden rounded-md border border-ink/10">
                <header className="flex items-center gap-3 border-b border-ink/10 bg-parchment/50 px-4 py-2.5">
                  <span className="text-[12.5px] font-medium text-ink">业务指标</span>
                  <span className="font-mono text-[10.5px] tabular-nums text-ink/45">
                    {String(draft.metrics.length).padStart(2, "0")}
                  </span>
                  <button
                    type="button"
                    onClick={() => setDraft((current) => current ? { ...current, metrics: [...current.metrics, { name: '', description: '', aliases: [], relevant_columns: [], source: 'manual' }] } : current)}
                    className="ml-auto rounded-sm border border-ink/20 px-2.5 py-1 text-[11.5px] text-ink/75 transition-colors hover:border-ink/35 hover:bg-white"
                  >
                    添加指标
                  </button>
                </header>

                {draft.metrics.length > 0 ? (
                  <ul className="divide-y divide-ink/[0.06]">
                    {draft.metrics.map((metric, index) => (
                      <li key={index} className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            aria-label="指标名称"
                            placeholder="指标名称"
                            value={metric.name}
                            onChange={(event) => updateMetric(index, { name: event.target.value })}
                            className="min-w-[140px] rounded-sm border border-ink/15 bg-white px-2 py-1 text-[12.5px] font-medium text-ink outline-none focus:border-moss/50"
                          />
                          <span className="rounded-sm bg-ink/[0.05] px-1.5 py-0.5 text-[10px] text-ink/50">
                            {{ llm: '大模型生成', rule: '规则补充', manual: '人工定义', unknown: '历史来源未知' }[metric.source ?? 'unknown']}
                          </span>
                          {metric.edited && (
                            <span className="text-[10px] text-ink/40">已人工修改</span>
                          )}
                          <button
                            type="button"
                            onClick={() => removeMetric(index)}
                            className="ml-auto rounded-sm p-1 text-ink/40 transition-colors hover:bg-tomato/10 hover:text-tomato"
                            aria-label="删除指标"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          <label className="block">
                            <span className="mb-1 block text-[11px] text-ink/50">指标口径</span>
                            <input
                              value={metric.description}
                              onChange={(event) => updateMetric(index, { description: event.target.value })}
                              className="w-full rounded-sm border border-ink/15 bg-white px-2 py-1 text-[12.5px] text-ink/80 outline-none focus:border-moss/50"
                            />
                          </label>
                          <label className="block">
                            <span className="mb-1 block text-[11px] text-ink/50">指标别名（用逗号分隔）</span>
                            <input
                              value={metric.aliases.join(", ")}
                              onChange={(event) => updateMetric(index, { aliases: splitAliases(event.target.value) })}
                              className="w-full rounded-sm border border-ink/15 bg-white px-2 py-1 text-[12.5px] text-ink/80 outline-none focus:border-moss/50"
                            />
                          </label>
                        </div>

                        <fieldset className="mt-2">
                          <legend className="text-[11px] text-ink/50">依赖字段（可跨同一知识库中的多张表）</legend>
                          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                            {draft.tables.filter((table) => table.selected !== false).flatMap((table) => table.columns.map((column) => {
                              const id = `${table.name}.${column.name}`;
                              return (
                                <label key={id} className="inline-flex items-center gap-1.5 text-[11.5px] text-ink/70">
                                  <input
                                    type="checkbox"
                                    checked={metric.relevant_columns.includes(id)}
                                    onChange={(event) => updateMetric(index, { relevant_columns: event.target.checked ? [...metric.relevant_columns, id] : metric.relevant_columns.filter((item) => item !== id) })}
                                    className="accent-[#186a4c]"
                                  />
                                  {table.sheet || table.name} · {column.sourceName || column.name}
                                </label>
                              );
                            }))}
                          </div>
                        </fieldset>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="px-4 py-3 text-[12px] leading-5 text-ink/50">
                    暂未推断出业务指标。你可以确认字段后，在这里补充可统计的指标口径；当前数据仍可按字段进行查询。
                  </div>
                )}
              </section>
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-ink/10 pt-4">
            {draft && !confirmed && (
              <button type="button" onClick={reset} className="rounded-sm border border-ink/15 px-4 py-2 text-[13px] text-ink/75 transition-colors hover:bg-ink/[0.04]">
                返回草稿列表
              </button>
            )}
            <button type="button" onClick={onClose} className="rounded-sm border border-ink/15 px-4 py-2 text-[13px] text-ink/75 transition-colors hover:bg-ink/[0.04]">
              关闭
            </button>
            {!draft && page === "import" && (
              <button
                type="button"
                disabled={!file || uploading}
                onClick={upload}
                className="inline-flex items-center gap-2 rounded-sm bg-ink px-4 py-2 text-[13px] font-medium text-parchment transition-colors hover:bg-soot disabled:cursor-not-allowed disabled:opacity-35"
              >
                {uploading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {uploading ? "解析并生成元数据..." : "开始导入"}
              </button>
            )}
            {draft && !confirmed && (
              <button
                type="button"
                disabled={confirming}
                onClick={confirm}
                className="inline-flex items-center gap-2 rounded-sm bg-ink px-4 py-2 text-[13px] font-medium text-parchment transition-colors hover:bg-soot disabled:cursor-not-allowed disabled:opacity-35"
              >
                {confirming ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {confirming ? "建立知识库中..." : "确认并建立知识库"}
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

