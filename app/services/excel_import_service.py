"""Excel 数据集导入服务。"""

import asyncio
import json
import re
import uuid
from datetime import date, datetime
from io import BytesIO
from typing import Any

from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import PromptTemplate
from openpyxl import load_workbook
from pypinyin import lazy_pinyin
from sqlalchemy import text

from app.agent.llm import llm
from app.conf.meta_config import MetaConfig, MetricConfig, TableConfig
from app.core.log import logger
from app.prompt.prompt_loader import load_prompt
from app.services.meta_knowledge_service import MetaKnowledgeService
from app.services.metadata_rules import is_categorical, prepare_review

MAX_FILE_SIZE = 100 * 1024 * 1024
MAX_SHEETS = 10
MAX_ROWS_PER_SHEET = 1_000_000
MAX_COLUMNS = 100
TYPE_SAMPLE_ROWS = 10_000
INSERT_BATCH_SIZE = 5_000
LLM_SAMPLE_VALUE_LIMIT = 20
LLM_SAMPLE_VALUE_LENGTH = 30


def _identifier(value: Any, fallback: str, max_length: int = 40) -> str:
    raw = "_".join(lazy_pinyin(str(value).strip()))
    normalized = re.sub(r"[^a-zA-Z0-9_]+", "_", raw).strip("_").lower()
    if not normalized:
        normalized = fallback
    if normalized[0].isdigit():
        normalized = f"c_{normalized}"
    return normalized[:max_length]


def _unique_identifiers(values: list[Any]) -> list[tuple[str, str]]:
    used: set[str] = set()
    result: list[tuple[str, str]] = []
    for index, value in enumerate(values, 1):
        original = str(value).strip() if value is not None else ""
        original = original or f"字段{index}"
        base = _identifier(original, f"column_{index}", 24)
        current = base
        suffix = 2
        while current in used:
            current = f"{base[:19]}_{suffix}"
            suffix += 1
        used.add(current)
        result.append((current, original))
    return result


def _infer_type(values: list[Any]) -> tuple[str, str]:
    present = [value for value in values if value is not None and value != ""]
    if not present:
        return "TEXT", "dimension"
    if all(isinstance(value, bool) for value in present):
        return "BOOLEAN", "dimension"
    if all(isinstance(value, int) and not isinstance(value, bool) for value in present):
        return "BIGINT", "measure"
    if all(isinstance(value, (int, float)) and not isinstance(value, bool) for value in present):
        return "DOUBLE", "measure"
    if all(isinstance(value, (datetime, date)) for value in present):
        return "DATETIME", "dimension"
    max_length = max(len(str(value)) for value in present)
    return (f"VARCHAR({min(max(max_length * 2, 64), 1000)})", "dimension")


def _inspect_workbook(content: bytes, filename: str) -> list[dict[str, Any]]:
    workbook = load_workbook(BytesIO(content), read_only=True, data_only=True)
    if len(workbook.sheetnames) > MAX_SHEETS:
        raise ValueError(f"一个文件最多支持 {MAX_SHEETS} 个工作表")

    suffix = uuid.uuid4().hex[:12]
    file_part = _identifier(filename.rsplit(".", 1)[0], "excel", 10)
    parsed: list[dict[str, Any]] = []
    for sheet_index, worksheet in enumerate(workbook.worksheets, 1):
        rows = worksheet.iter_rows(values_only=True)
        header = next(rows, None)
        if not header or not any(value is not None and str(value).strip() for value in header):
            continue
        if len(header) > MAX_COLUMNS:
            raise ValueError(f"工作表“{worksheet.title}”超过 {MAX_COLUMNS} 列")
        columns = _unique_identifiers(list(header))
        sample_rows: list[list[Any]] = []
        row_count = 0
        for row in rows:
            values = list(row[: len(columns)])
            values.extend([None] * (len(columns) - len(values)))
            if any(value is not None and value != "" for value in values):
                row_count += 1
                if len(sample_rows) < TYPE_SAMPLE_ROWS:
                    sample_rows.append(values)
            if row_count > MAX_ROWS_PER_SHEET:
                raise ValueError(f"工作表“{worksheet.title}”超过 {MAX_ROWS_PER_SHEET} 行")

        sql_types: list[str] = []
        roles: list[str] = []
        for column_index in range(len(columns)):
            sql_type, role = _infer_type([row[column_index] for row in sample_rows])
            source_name = columns[column_index][1]
            looks_like_id = bool(
                re.search(r"(^|_)id$|编号|编码|订单号|单号|sku", source_name, re.IGNORECASE)
            )
            if looks_like_id or is_categorical(source_name):
                role = "dimension"
            sql_types.append(sql_type)
            roles.append(role)
        sheet_part = _identifier(worksheet.title, f"sheet_{sheet_index}", 10)
        parsed.append(
            {
                "sheet": worksheet.title,
                "table": f"upload_{file_part}_{sheet_part}_{suffix}",
                "columns": columns,
                "types": sql_types,
                "roles": roles,
                "row_count": row_count,
                "sample_distinct": [
                    {str(row[index]) for row in sample_rows if row[index] is not None and row[index] != ""}
                    for index in range(len(columns))
                ],
            }
        )
    workbook.close()
    if not parsed:
        raise ValueError("Excel 中没有可导入的数据工作表")
    return parsed


def _json_list(value: Any) -> list:
    """把 MySQL JSON 列返回的字符串或列表统一转成 Python 列表。"""
    if value is None:
        return []
    if isinstance(value, list):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, list) else [value]
        except (json.JSONDecodeError, ValueError):
            return [value]
    return [value]


def _read_row_batch(rows, width: int) -> list[dict[str, Any]]:
    """Run XML iteration in a worker thread; retain at most one insert batch."""
    batch = []
    for row in rows:
        values = list(row[:width])
        values.extend([None] * (width - len(values)))
        if not any(value is not None and value != "" for value in values):
            continue
        batch.append({f"v{index}": value for index, value in enumerate(values)})
        if len(batch) >= INSERT_BATCH_SIZE:
            break
    return batch


class ExcelImportService:
    def __init__(self, meta_knowledge_service: MetaKnowledgeService):
        self.meta_knowledge_service = meta_knowledge_service
        self.dw_repository = meta_knowledge_service.dw_mysql_repository
        self.meta_mysql_repository = meta_knowledge_service.meta_mysql_repository

    @staticmethod
    def _fallback_metrics(tables: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """为旧草稿补齐事件日志的基础计数指标。"""
        metrics: list[dict[str, Any]] = []
        for table in tables:
            columns = table.get("columns", [])
            by_source = {
                str(column.get("sourceName") or column.get("name") or "").lower(): column.get("name")
                for column in columns
            }
            def find(tokens: tuple[str, ...]):
                return next((name for source, name in by_source.items() if any(token in source for token in tokens)), None)
            behavior = find(("行为", "behavior", "动作", "事件"))
            user = find(("用户", "user", "会员"))
            item = find(("商品", "item", "sku"))
            table_name = table["name"]
            if behavior:
                metrics.append({"name": "behavior_event_count", "description": "行为日志记录条数；每一行代表一次用户行为事件。", "aliases": ["行为次数", "行为事件数", "行为记录数"], "relevant_columns": [f"{table_name}.{behavior}"]})
            if user:
                metrics.append({"name": "unique_user_count", "description": "去重后的用户数量；按用户标识去重统计。", "aliases": ["用户数", "独立用户数", "UV"], "relevant_columns": [f"{table_name}.{user}"]})
            if item:
                metrics.append({"name": "unique_item_count", "description": "去重后的商品数量；按商品标识去重统计。", "aliases": ["商品数", "独立商品数", "商品数量"], "relevant_columns": [f"{table_name}.{item}"]})
        for metric in metrics:
            metric['source'] = 'rule'
        return metrics

    @staticmethod
    def _parse_llm_json(raw: str) -> dict:
        """从 LLM 输出中提取 JSON 对象，容忍前后多余文字或代码块标记。"""
        start = raw.find("{")
        end = raw.rfind("}")
        if start == -1 or end == -1 or end <= start:
            raise ValueError("LLM 未返回有效 JSON")
        return json.loads(raw[start : end + 1])

    async def _enrich_sheets_with_llm(
        self, sheets: list[dict[str, Any]]
    ) -> dict[str, dict[str, Any]]:
        """用 LLM 根据工作表名称、字段名和抽样取值生成表描述、字段描述/别名与指标口径。"""
        result: dict[str, dict[str, Any]] = {}
        prompt = PromptTemplate(
            template=load_prompt("enrich_sheet_metadata"),
            input_variables=["table", "sheet_name", "columns"],
        )
        chain = prompt | llm | StrOutputParser()

        for sheet in sheets:
            table = sheet["table"]
            sheet_name = sheet["sheet"]
            lines: list[str] = []
            for (name, original), distinct in zip(
                sheet["columns"], sheet["sample_distinct"]
            ):
                samples = [
                    str(value)[:LLM_SAMPLE_VALUE_LENGTH]
                    for value in list(distinct)[:LLM_SAMPLE_VALUE_LIMIT]
                ]
                lines.append(
                    f"- id: {table}.{name}\n"
                    f"  display_name: {original}\n"
                    f"  sample_values: [{', '.join(samples)}]"
                )
            columns_text = "\n".join(lines)

            raw = await chain.ainvoke(
                {"table": table, "sheet_name": sheet_name, "columns": columns_text}
            )
            parsed = self._parse_llm_json(raw)

            column_meta: dict[str, dict[str, Any]] = {}
            for item in parsed.get("columns", []):
                column_id = item.get("name")
                if not column_id:
                    continue
                description = str(item.get("description") or "").strip()
                aliases = [
                    str(alias).strip()
                    for alias in item.get("aliases") or []
                    if str(alias).strip()
                ]
                column_meta[column_id] = {
                    "description": description,
                    "aliases": aliases,
                }

            result[table] = {
                "table_description": str(
                    parsed.get("table_description") or ""
                ).strip(),
                "columns": column_meta,
                "metrics": parsed.get("metrics") or [],
            }

        return result

    async def import_file(self, content: bytes, filename: str, progress=None, draft_id=None) -> dict[str, Any]:
        async def report(**data):
            if progress:
                await progress(**data)
        if not filename.lower().endswith(".xlsx"):
            raise ValueError("当前仅支持 .xlsx 文件")
        if not content:
            raise ValueError("上传文件为空")
        if len(content) > MAX_FILE_SIZE:
            raise ValueError("Excel 文件不能超过 100 MB")

        await report(stage='读取工作表', processed=0)
        sheets = await asyncio.to_thread(_inspect_workbook, content, filename)
        await report(stage='生成元数据草稿')
        try:
            enriched = await asyncio.wait_for(self._enrich_sheets_with_llm(sheets), timeout=120)
        except Exception as exc:
            logger.warning(f"LLM 增强元数据失败，回退到模板生成：{exc}")
            enriched = {}

        table_drafts: list[dict[str, Any]] = []
        metric_drafts: list[dict[str, Any]] = []
        metric_names: set[str] = set()

        for sheet in sheets:
            table = sheet["table"]
            row_count = sheet["row_count"]
            sheet_meta = enriched.get(table, {})
            column_meta = sheet_meta.get("columns", {})
            table_description = sheet_meta.get("table_description") or (
                f"从 Excel 文件“{filename}”的工作表“{sheet['sheet']}”导入的数据"
            )
            valid_column_ids = {f"{table}.{name}" for (name, _) in sheet["columns"]}

            column_drafts: list[dict[str, Any]] = []
            for index, ((name, original), role) in enumerate(
                zip(sheet["columns"], sheet["roles"])
            ):
                distinct = sheet["sample_distinct"][index]
                sync = role == "dimension" and len(distinct) <= 200 and len(distinct) <= max(row_count // 2, 20)
                column_id = f"{table}.{name}"
                meta = column_meta.get(column_id, {})
                description = meta.get("description") or f"Excel 列“{original}”"
                aliases = list(meta.get("aliases") or [])
                if original and original != name and original not in aliases:
                    aliases.insert(0, original)
                column_drafts.append(
                    {
                        "name": name,
                        "sourceName": original,
                        "type": sheet["types"][index],
                        "role": role,
                        "sync": sync,
                        "description": description,
                        "aliases": aliases,
                    }
                )

            table_drafts.append(
                {
                    "name": table,
                    "sheet": sheet["sheet"],
                    "role": "fact",
                    "description": table_description,
                    "rows": row_count,
                    "columns": column_drafts,
                }
            )

            sheet_metric_count = 0
            for metric in sheet_meta.get("metrics", []):
                metric_name = str(metric.get("name") or "").strip()
                metric_description = str(metric.get("description") or "").strip()
                metric_aliases = [
                    str(alias).strip()
                    for alias in metric.get("aliases") or []
                    if str(alias).strip()
                ]
                relevant_columns = [
                    str(col).strip()
                    for col in metric.get("relevant_columns") or []
                    if str(col).strip() and str(col).strip() in valid_column_ids
                ]
                if not metric_name or not metric_description or not relevant_columns:
                    continue
                unique_name = metric_name
                suffix = 2
                while unique_name in metric_names:
                    unique_name = f"{metric_name}_{suffix}"
                    suffix += 1
                metric_names.add(unique_name)
                metric_drafts.append(
                    {
                        "name": unique_name,
                        "source": "llm",
                        "description": metric_description,
                        "aliases": metric_aliases,
                        "relevant_columns": relevant_columns,
                    }
                )
                sheet_metric_count += 1

            # 行为日志没有金额字段时，仍可提供可验证的计数类指标。
            # 这些指标只依赖当前表字段，后续仍会进入人工审核。
            if sheet_metric_count == 0:
                by_source = {
                    original.lower(): name
                    for name, original in sheet["columns"]
                }
                behavior_name = next(
                    (by_source[key] for key in by_source if any(token in key for token in ("行为", "behavior", "动作", "事件"))),
                    None,
                )
                user_name = next(
                    (by_source[key] for key in by_source if any(token in key for token in ("用户", "user", "会员"))),
                    None,
                )
                item_name = next(
                    (by_source[key] for key in by_source if any(token in key for token in ("商品", "item", "sku"))),
                    None,
                )
                if behavior_name:
                    metric_drafts.append({
                        "name": "behavior_event_count",
                        "description": "行为日志记录条数；每一行代表一次用户行为事件。",
                        "aliases": ["行为次数", "行为事件数", "行为记录数"],
                        "relevant_columns": [f"{table}.{behavior_name}"],
                    })
                if user_name:
                    metric_drafts.append({
                        "name": "unique_user_count",
                        "description": "去重后的用户数量；按用户标识去重统计。",
                        "aliases": ["用户数", "独立用户数", "UV"],
                        "relevant_columns": [f"{table}.{user_name}"],
                    })
                if item_name:
                    metric_drafts.append({
                        "name": "unique_item_count",
                        "description": "去重后的商品数量；按商品标识去重统计。",
                        "aliases": ["商品数", "独立商品数", "商品数量"],
                        "relevant_columns": [f"{table}.{item_name}"],
                    })

        draft_id = draft_id or uuid.uuid4().hex
        knowledge_base_id = f"excel_{draft_id}"
        knowledge_base_name = filename.rsplit(".", 1)[0] or "Excel 知识库"
        for metric in metric_drafts:
            metric.setdefault('source', 'rule')
        draft_data = {
            "filename": filename,
            "knowledge_base_id": knowledge_base_id,
            "knowledge_base_name": knowledge_base_name,
            "tables": table_drafts,
            "metrics": metric_drafts,
        }
        prepare_review(draft_data)
        async with self.meta_mysql_repository.session.begin():
            await self.meta_mysql_repository.save_draft(draft_id, draft_data)

        return {
            "draft_id": draft_id,
            "filename": filename,
            "knowledge_base_id": knowledge_base_id,
            "knowledge_base_name": knowledge_base_name,
            "tables": table_drafts,
            "metrics": metric_drafts,
        }

    async def _import_selected_sheets(
        self, content: bytes, selected_tables: list[dict[str, Any]], draft_id: str
    ) -> None:
        """只把审核后选中的工作表导入数仓，并通过临时表一次性切换。"""
        sheets = await asyncio.to_thread(_inspect_workbook, content, "upload.xlsx")
        sheet_by_name = {sheet["sheet"]: sheet for sheet in sheets}
        selected: list[tuple[dict[str, Any], dict[str, Any]]] = []
        for table in selected_tables:
            name = str(table.get("name") or "")
            sheet_name = str(table.get("sheet") or "")
            if not re.fullmatch(r"upload_[a-z0-9_]+", name):
                raise ValueError(f"非法导入表名：{name}")
            sheet = sheet_by_name.get(sheet_name)
            if sheet is None:
                raise ValueError(f"上传文件中找不到工作表：{sheet_name}")
            selected.append((table, sheet))

        # 已经由此前确认尝试完成导入的表可以复用；只补导缺失的选中表。
        existing_result = await self.dw_repository.session.execute(
            text(
                "SELECT table_name FROM information_schema.tables "
                "WHERE table_schema=DATABASE() AND table_name IN ("
                + ",".join(f":name_{i}" for i in range(len(selected)))
                + ")"
            ),
            {f"name_{i}": table["name"] for i, (table, _) in enumerate(selected)},
        )
        existing = set(existing_result.scalars())
        await self.dw_repository.session.rollback()
        table_ids = [table["name"] for table, _ in selected]
        placeholders = ",".join(f":table_{i}" for i in range(len(table_ids)))
        registered_result = await self.meta_mysql_repository.session.execute(
            text(f"SELECT id FROM table_info WHERE id IN ({placeholders})"),
            {f"table_{i}": table_id for i, table_id in enumerate(table_ids)},
        )
        registered = set(registered_result.scalars())
        await self.meta_mysql_repository.session.rollback()
        # A registered table means a previous confirm completed, so preserve its data.
        # An unregistered table is an interrupted attempt; replace that orphan from source.
        pending = [(table, sheet) for table, sheet in selected if table["name"] not in registered]
        if not pending:
            return

        session = self.dw_repository.session
        workbook = await asyncio.to_thread(load_workbook, BytesIO(content), read_only=True, data_only=True)
        staging: list[tuple[str, str]] = []
        try:
            for index, (table, sheet) in enumerate(pending):
                target = table["name"]
                stage = f"upload_stage_{draft_id[:12]}_{index}"
                if not re.fullmatch(r"upload_stage_[a-f0-9]+_\d+", stage):
                    raise ValueError("无法生成安全的临时表名")
                await session.execute(text(f"DROP TABLE IF EXISTS `{stage}`"))
                if target in existing:
                    await session.execute(text(f"DROP TABLE IF EXISTS `{target}`"))
                staging.append((stage, target))
                definitions = ", ".join(
                    f"`{name}` {sql_type} NULL"
                    for (name, _), sql_type in zip(sheet["columns"], sheet["types"])
                )
                await session.execute(text(f"CREATE TABLE `{stage}` ({definitions})"))
                columns = [name for name, _ in sheet["columns"]]
                column_sql = ", ".join(f"`{name}`" for name in columns)
                bind_sql = ", ".join(f":v{i}" for i in range(len(columns)))
                insert_sql = text(f"INSERT INTO `{stage}` ({column_sql}) VALUES ({bind_sql})")
                rows = workbook[sheet["sheet"]].iter_rows(min_row=2, values_only=True)
                while batch := await asyncio.to_thread(_read_row_batch, rows, len(columns)):
                    await session.execute(insert_sql, batch)

            rename_sql = ", ".join(f"`{stage}` TO `{target}`" for stage, target in staging)
            await session.execute(text(f"RENAME TABLE {rename_sql}"))
        except Exception:
            for stage, _ in staging:
                await session.execute(text(f"DROP TABLE IF EXISTS `{stage}`"))
            raise
        finally:
            await asyncio.to_thread(workbook.close)

    async def confirm(
        self,
        tables: list[TableConfig],
        metrics: list[MetricConfig] | None,
        draft_id: str | None = None,
        draft_data: dict | None = None,
        knowledge_base_id: str | None = None,
        knowledge_base_name: str | None = None,
        source_content: bytes | None = None,
    ) -> None:
        """导入选中的工作表并重建知识库元数据；失败时尽量恢复原元数据。"""
        table_ids = [table.name for table in tables]
        knowledge_base_id = knowledge_base_id or f"excel_{draft_id or uuid.uuid4().hex}"
        existing_name = await self.meta_mysql_repository.get_knowledge_base_name(knowledge_base_id)
        if existing_name:
            knowledge_base_name = existing_name
        elif not knowledge_base_name:
            filename = (draft_data or {}).get("filename", "")
            knowledge_base_name = filename.rsplit(".", 1)[0] or "Excel 知识库"

        # 上传导入的草稿只保留在本地文件和元数据草稿中。直到用户确认后，
        # 才从源文件导入被选中的工作表，未选中的 sheet 不会产生数仓物理表。
        if source_content is not None and draft_data is not None:
            await self._import_selected_sheets(
                source_content,
                draft_data.get("tables", []),
                draft_id or uuid.uuid4().hex,
            )

        # 先保存被替换表的完整定义。MySQL、Qdrant、ES 无法共用单一事务，
        # 所以失败时执行补偿：清理本次部分写入，再按快照恢复旧定义和索引。
        old_tables: list[TableConfig] = []
        old_metrics: dict[tuple[str, tuple[str, ...]], MetricConfig] = {}
        for table_id in table_ids:
            old = await self.get_table_meta(table_id)
            if not old:
                continue
            old_table = old["tables"][0]
            old_tables.append(TableConfig(
                name=old_table["name"], role=old_table["role"],
                description=old_table["description"],
                columns=[
                    ColumnConfig(
                        name=column["name"], role=column["role"],
                        description=column["description"], alias=column["aliases"],
                        sync=column["sync"],
                    ) for column in old_table["columns"]
                ],
            ))
            for metric in old["metrics"]:
                relevant = metric["relevant_columns"]
                key = (metric["name"], tuple(sorted(relevant)))
                old_metrics[key] = MetricConfig(
                    name=metric["name"], description=metric["description"],
                    relevant_columns=relevant, alias=metric["aliases"],
                )

        # 查询操作可能开启了隐式事务，先结束它再进入覆盖更新事务。
        await self.meta_mysql_repository.session.rollback()
        try:
            if table_ids:
                await self.meta_knowledge_service.delete_tables(table_ids)
            await self.meta_knowledge_service.build_config(
                MetaConfig(
                    tables=tables,
                    metrics=metrics,
                    knowledge_base_id=knowledge_base_id,
                    knowledge_base_name=knowledge_base_name,
                )
            )
        except Exception as build_error:
            recovery_errors: list[str] = []
            try:
                await self.meta_mysql_repository.session.rollback()
                await self.meta_knowledge_service.delete_tables(table_ids)
            except Exception as recovery_error:
                # delete_tables 删除 MySQL 后才清理外部索引；即使外部索引暂时不可用，
                # 仍继续恢复 MySQL 快照，避免留下空知识库。
                recovery_errors.append(str(recovery_error))
                logger.exception("清理部分新索引失败，继续恢复旧元数据")
                try:
                    await self.meta_mysql_repository.session.rollback()
                    async with self.meta_mysql_repository.session.begin():
                        for table_id in table_ids:
                            await self.meta_mysql_repository.delete_table_metadata(table_id)
                except Exception as metadata_cleanup_error:
                    recovery_errors.append(str(metadata_cleanup_error))
            if old_tables:
                try:
                    await self.meta_knowledge_service.build_config(
                        MetaConfig(
                            tables=old_tables,
                            metrics=list(old_metrics.values()) or None,
                            knowledge_base_id=knowledge_base_id,
                            knowledge_base_name=knowledge_base_name,
                        )
                    )
                except Exception as restore_error:
                    recovery_errors.append(str(restore_error))
            if recovery_errors:
                logger.error("知识库自动恢复未完全成功：%s", recovery_errors)
                raise RuntimeError(
                    f"知识库更新失败：{build_error}；自动恢复未完全成功：{'；'.join(recovery_errors)}"
                ) from build_error
            recovery_action = "已恢复旧元数据和索引" if old_tables else "已清理本次部分写入"
            raise RuntimeError(f"知识库更新失败，{recovery_action}：{build_error}") from build_error

        if draft_id and draft_data is not None:
            old = await self.meta_mysql_repository.get_draft(draft_id)
            if old and old.get("filename") and not draft_data.get("filename"):
                draft_data = {**draft_data, "filename": old["filename"]}
            await self.meta_mysql_repository.session.rollback()
            async with self.meta_mysql_repository.session.begin():
                await self.meta_mysql_repository.save_draft(draft_id, draft_data)

    async def list_drafts(self) -> list[dict]:
        """列出所有持久化草稿。"""
        drafts = await self.meta_mysql_repository.list_drafts()
        for draft in drafts:
            if not draft.get("metrics"):
                draft["metrics"] = self._fallback_metrics(draft.get("tables", []))
            prepare_review(draft)
        return drafts

    async def get_draft(self, draft_id: str) -> dict | None:
        """读取指定草稿内容。"""
        draft = await self.meta_mysql_repository.get_draft(draft_id)
        if draft and not draft.get("metrics"):
            draft["metrics"] = self._fallback_metrics(draft.get("tables", []))
        if draft:
            prepare_review(draft)
        return draft

    async def delete_draft(self, draft_id: str) -> None:
        """删除指定草稿。"""
        async with self.meta_mysql_repository.session.begin():
            await self.meta_mysql_repository.delete_draft(draft_id)

    async def get_table_meta(self, table_id: str) -> dict | None:
        """反向加载已建库表的元数据，组装成可编辑的草稿结构。"""
        metadata = await self.meta_mysql_repository.get_table_metadata(table_id)
        if metadata is None:
            return None

        synced_ids = (
            await self.meta_knowledge_service.value_es_repository.list_synced_column_ids(
                table_id
            )
        )

        columns = []
        for column in metadata["columns"]:
            aliases = _json_list(column.get("alias"))
            columns.append(
                {
                    "name": column["name"],
                    "sourceName": aliases[0] if aliases else column["name"],
                    "type": column.get("type") or "",
                    "role": column.get("role") or "",
                    "sync": column["id"] in synced_ids,
                    "description": column.get("description") or "",
                    "aliases": aliases,
                }
            )

        metrics = [
            {
                "name": metric["name"],
                "description": metric.get("description") or "",
                "aliases": _json_list(metric.get("alias")),
                "relevant_columns": _json_list(metric.get("relevant_columns")),
            }
            for metric in metadata["metrics"]
        ]

        review = {
            "filename": "",
            "knowledge_base_id": metadata.get("knowledge_base_id") or "",
            "knowledge_base_name": metadata.get("knowledge_base_name") or "",
            "tables": [
                {
                    "name": metadata["name"],
                    "sheet": metadata["name"],
                    "role": metadata["role"],
                    "description": metadata["description"],
                    "rows": await self.dw_repository.count_rows(table_id),
                    "columns": columns,
                }
            ],
            "metrics": metrics,
        }
        # Recover human review flags and provenance without replacing live definitions.
        drafts = await self.meta_mysql_repository.list_drafts()
        for saved in drafts:
            for saved_table in saved.get('tables', []):
                if saved_table['name'] != table_id:
                    continue
                for column in columns:
                    old = next((c for c in saved_table.get('columns', []) if c['name'] == column['name']), None)
                    if old and old.get('description') == column['description'] and old.get('role') == column['role']:
                        column['role_reviewed'] = old.get('role_reviewed', False)
                        column['encoding_reviewed'] = old.get('encoding_reviewed', False)
                for metric in metrics:
                    old = next((m for m in saved.get('metrics', []) if m['name'] == metric['name'] and m.get('description') == metric['description'] and set(m.get('relevant_columns', [])) == set(metric['relevant_columns'])), None)
                    if old:
                        metric['source'] = old.get('source', 'unknown')
                        metric['edited'] = old.get('edited', False)
        return prepare_review(review)

    async def delete_table(self, table_id: str) -> bool:
        """删除某张已建库表的元数据（不含数仓业务数据），返回是否确实删除。"""
        metadata = await self.meta_mysql_repository.get_table_metadata(table_id)
        # 查询会开启隐式事务，先回滚结束它，避免 delete_tables 内 session.begin 冲突
        await self.meta_mysql_repository.session.rollback()
        if metadata is None:
            return False
        await self.meta_knowledge_service.delete_tables([table_id])
        return True
