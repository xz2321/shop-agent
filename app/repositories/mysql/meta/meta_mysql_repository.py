"""
元数据库 MySQL 仓储

这一层对应文档里的 Meta Repository，负责接收业务实体并落到 Meta MySQL
Repository 自身只关心“如何写入”，而“哪些写操作要放在同一笔事务里”，由 Service 层统一决定

表 字段 指标和字段指标关系都会先以业务实体流转，再在这里统一转成 ORM 模型
问数链路运行时也会从这里读取元数据，用来把召回到的 id 补齐成完整实体
"""

import json

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.entities.column_info import ColumnInfo
from app.entities.column_metric import ColumnMetric
from app.entities.metric_info import MetricInfo
from app.entities.table_info import TableInfo
from app.models.column_info import ColumnInfoMySQL
from app.models.dataset_draft import DatasetDraftMySQL
from app.models.table_info import TableInfoMySQL
from app.repositories.mysql.meta.mappers.column_info_mapper import ColumnInfoMapper
from app.repositories.mysql.meta.mappers.column_metric_mapper import ColumnMetricMapper
from app.repositories.mysql.meta.mappers.metric_info_mapper import MetricInfoMapper
from app.repositories.mysql.meta.mappers.table_info_mapper import TableInfoMapper


class MetaMySQLRepository:
    """负责把元数据业务实体持久化到 Meta MySQL"""

    def __init__(self, session: AsyncSession):
        self.session = session

    async def column_ids_for_table(self, table_id: str) -> list[str]:
        result = await self.session.execute(text("SELECT id FROM column_info WHERE table_id=:table_id"), {"table_id": table_id})
        return list(result.scalars())

    async def column_ids_for_tables(self, table_ids: list[str]) -> list[str]:
        if not table_ids:
            return []
        params = {f"table_{index}": table_id for index, table_id in enumerate(table_ids)}
        placeholders = ", ".join(f":table_{index}" for index in range(len(table_ids)))
        result = await self.session.execute(
            text(f"SELECT id FROM column_info WHERE table_id IN ({placeholders})"), params
        )
        return list(result.scalars())

    async def knowledge_base_table_ids(self, knowledge_base_id: str) -> list[str]:
        result = await self.session.execute(
            text("SELECT id FROM table_info WHERE knowledge_base_id=:kb_id ORDER BY id"),
            {"kb_id": knowledge_base_id},
        )
        return list(result.scalars())

    async def get_knowledge_base_name(self, knowledge_base_id: str) -> str | None:
        result = await self.session.execute(
            text("SELECT knowledge_base_name FROM table_info WHERE knowledge_base_id=:kb_id LIMIT 1"),
            {"kb_id": knowledge_base_id},
        )
        return result.scalar_one_or_none()

    async def knowledge_base_name_exists(
        self, name: str, excluding_id: str | None = None
    ) -> bool:
        sql = (
            "SELECT 1 FROM table_info WHERE LOWER(TRIM(knowledge_base_name))="
            "LOWER(TRIM(:name))"
        )
        params: dict[str, str] = {"name": name}
        if excluding_id is not None:
            sql += " AND knowledge_base_id<>:excluding_id"
            params["excluding_id"] = excluding_id
        result = await self.session.execute(text(sql + " LIMIT 1"), params)
        return result.first() is not None

    async def rename_knowledge_base(self, knowledge_base_id: str, name: str) -> bool:
        result = await self.session.execute(
            text(
                "UPDATE table_info SET knowledge_base_name=:name "
                "WHERE knowledge_base_id=:kb_id"
            ),
            {"name": name, "kb_id": knowledge_base_id},
        )
        return result.rowcount > 0

    async def list_knowledge_bases(self) -> list[dict]:
        result = await self.session.execute(
            text(
                "SELECT knowledge_base_id, knowledge_base_name, id AS table_id "
                "FROM table_info WHERE knowledge_base_id IS NOT NULL "
                "ORDER BY knowledge_base_name, id"
            )
        )
        groups: dict[str, dict] = {}
        for row in result.mappings():
            kb_id = row["knowledge_base_id"]
            group = groups.setdefault(
                kb_id,
                {"id": kb_id, "name": row["knowledge_base_name"] or kb_id, "tables": []},
            )
            group["tables"].append(row["table_id"])
        return list(groups.values())

    def save_table_infos(self, table_infos: list[TableInfo]):
        """批量保存表元数据。输入仍然是业务实体，而不是 ORM 模型"""
        self.session.add_all(
            [TableInfoMapper.to_model(table_info) for table_info in table_infos]
        )

    def save_column_infos(self, column_infos: list[ColumnInfo]):
        """批量保存字段元数据。实体到模型的转换统一通过 Mapper 完成"""
        self.session.add_all(
            [ColumnInfoMapper.to_model(column_info) for column_info in column_infos]
        )

    def save_metric_infos(self, metric_infos: list[MetricInfo]):
        """批量保存指标元数据。指标本身和字段关联关系分开写入"""
        self.session.add_all(
            [MetricInfoMapper.to_model(metric_info) for metric_info in metric_infos]
        )

    def save_column_metrics(self, column_metrics: list[ColumnMetric]):
        """批量保存字段与指标的关联关系"""
        self.session.add_all(
            [
                ColumnMetricMapper.to_model(column_metric)
                for column_metric in column_metrics
            ]
        )

    async def get_column_info_by_id(self, id: str) -> ColumnInfo | None:
        """按字段 id 查询字段元数据，供召回信息合并阶段补齐字段上下文"""

        column_info: ColumnInfoMySQL | None = await self.session.get(
            ColumnInfoMySQL, id
        )
        if column_info:
            return ColumnInfoMapper.to_entity(column_info)
        else:
            return None

    async def get_table_info_by_id(self, id: str) -> TableInfo | None:
        """按表 id 查询表元数据，最终组装成提示词里的表结构信息"""

        table_info: TableInfoMySQL | None = await self.session.get(TableInfoMySQL, id)
        if table_info:
            return TableInfoMapper.to_entity(table_info)
        else:
            return None

    async def get_key_columns_by_table_id(self, table_id: str) -> list[ColumnInfo]:
        """查询指定表的主外键字段，避免 Join 关键字段被向量召回漏掉"""

        # 主外键字段用于后续生成 join 条件，不能完全依赖向量召回命中
        sql = "select * from column_info where table_id = :table_id and role in ('primary_key','foreign_key')"
        # :table_id 是 SQLAlchemy text SQL 的占位符，实际值通过第二个参数传入
        result = await self.session.execute(text(sql), {"table_id": table_id})
        # mappings() 会把结果行转成类似字典的结构，便于解包成 ColumnInfo
        return [ColumnInfo(**dict(row)) for row in result.mappings().fetchall()]

    async def list_tables(self) -> list[TableInfo]:
        result = await self.session.execute(text("select * from table_info order by name"))
        return [TableInfo(**dict(row)) for row in result.mappings().fetchall()]

    async def save_draft(self, draft_id: str, data: dict):
        """保存或覆盖数据集元数据草稿。"""
        await self.session.merge(DatasetDraftMySQL(id=draft_id, data=data))

    async def get_draft(self, draft_id: str) -> dict | None:
        """按编号读取草稿内容。"""
        draft = await self.session.get(DatasetDraftMySQL, draft_id)
        if not draft:
            return None
        data = draft.data
        if isinstance(data, str):
            try:
                data = json.loads(data)
            except json.JSONDecodeError:
                return None
        return data if isinstance(data, dict) else None

    async def list_drafts(self) -> list[dict]:
        """列出所有草稿，附带草稿编号。"""
        result = await self.session.execute(
            text("select id, data from dataset_draft order by id")
        )
        drafts = []
        for row in result.mappings().fetchall():
            data = row["data"] or {}
            if isinstance(data, str):
                try:
                    data = json.loads(data)
                except json.JSONDecodeError:
                    data = {}
            if not isinstance(data, dict):
                data = {}
            drafts.append({"id": row["id"], **data})
        return drafts

    async def delete_draft(self, draft_id: str):
        """删除指定草稿。"""
        draft = await self.session.get(DatasetDraftMySQL, draft_id)
        if draft:
            await self.session.delete(draft)

    async def get_metric_ids_by_table(self, table_id: str) -> list[str]:
        """查询某张表关联的指标编号，供覆盖更新时清理向量索引。"""
        sql = (
            "select distinct metric_id from column_metric where column_id in "
            "(select id from column_info where table_id = :table_id)"
        )
        result = await self.session.execute(text(sql), {"table_id": table_id})
        return [row[0] for row in result.fetchall()]

    async def delete_table_metadata(self, table_id: str):
        """删除某张表的结构化元数据：指标、字段指标关系、字段和表本身。"""
        # 先删指标本身，此时 column_metric 关联仍在，可用于定位该表指标
        await self.session.execute(
            text(
                "delete from metric_info where id in "
                "(select distinct metric_id from column_metric where column_id in "
                "(select id from column_info where table_id = :table_id))"
            ),
            {"table_id": table_id},
        )
        await self.session.execute(
            text(
                "delete from column_metric where column_id in "
                "(select id from column_info where table_id = :table_id)"
            ),
            {"table_id": table_id},
        )
        await self.session.execute(
            text("delete from column_info where table_id = :table_id"),
            {"table_id": table_id},
        )
        await self.session.execute(
            text("delete from table_info where id = :table_id"),
            {"table_id": table_id},
        )

    async def get_table_metadata(self, table_id: str) -> dict | None:
        """读取某张表的结构化元数据（表、字段、指标），用于反向加载后编辑。"""
        table = await self.session.get(TableInfoMySQL, table_id)
        if table is None:
            return None

        columns_result = await self.session.execute(
            text("select * from column_info where table_id = :table_id order by id"),
            {"table_id": table_id},
        )
        columns = [dict(row) for row in columns_result.mappings().fetchall()]

        metrics_result = await self.session.execute(
            text(
                "select * from metric_info where id in "
                "(select distinct cm.metric_id from column_metric cm "
                "inner join column_info c on c.id = cm.column_id "
                "where c.table_id = :table_id)"
            ),
            {"table_id": table_id},
        )
        metrics = [dict(row) for row in metrics_result.mappings().fetchall()]

        return {
            "name": table.name or table.id,
            "role": table.role or "fact",
            "description": table.description or "",
            "knowledge_base_id": table.knowledge_base_id or "",
            "knowledge_base_name": table.knowledge_base_name or "",
            "columns": columns,
            "metrics": metrics,
        }
