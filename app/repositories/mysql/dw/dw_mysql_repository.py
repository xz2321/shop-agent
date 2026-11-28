"""
数仓 MySQL 仓储

这一层对应文档里的 DW Repository，职责是到真实数仓中补齐配置文件里
没有显式维护的信息，例如字段类型和字段示例值。Service 层只关心
“需要哪些信息”，具体怎样查数仓由仓储层统一封装
SQL 生成闭环中的数据库环境读取 SQL 校验和最终查询执行也集中放在这里
"""

import re

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlglot import exp, parse_one


MAX_QUERY_RESULT_ROWS = 1000


class DWMySQLRepository:
    """负责查询数仓真实表结构和字段样例值"""

    def __init__(self, session: AsyncSession):
        self.session = session

    async def get_column_types(self, table_name: str) -> dict[str, str]:
        """查询整张表的字段类型，作为 ColumnInfo.type 的真实来源"""
        sql = f"show columns from {table_name}"
        result = await self.session.execute(text(sql))
        result_dict = result.mappings().fetchall()
        return {row["Field"]: row["Type"] for row in result_dict}

    async def count_rows(self, table_name: str) -> int:
        """Return the exact row count for a validated table identifier."""
        if not re.fullmatch(r"[A-Za-z0-9_]+", table_name):
            raise ValueError("非法数据表名称")
        result = await self.session.execute(text(f"SELECT COUNT(*) FROM `{table_name}`"))
        return int(result.scalar_one())

    async def get_column_values(
        self, table_name: str, column_name: str, limit: int = 10
    ) -> list:
        """抽样查询字段示例值，供元数据入库和后续检索链路复用"""
        sql = f"select distinct {column_name} from {table_name} limit {limit}"
        result = await self.session.execute(text(sql))
        return [row[0] for row in result.fetchall()]

    async def get_db_info(self):
        """读取当前数仓数据库的方言和版本，供 SQL 生成提示词使用"""

        sql = "select version()"
        result = await self.session.execute(text(sql))
        version = result.scalar()

        # dialect 来自 SQLAlchemy 当前绑定的数据库方言，例如 mysql
        dialect = self.session.bind.dialect.name
        return {"dialect": dialect, "version": version}

    async def validate(self, sql: str):
        """用 EXPLAIN 让数据库提前解析 SQL，发现语法 表名 字段名等错误"""
        sql = f"explain {sql}"
        await self.session.execute(text(sql))

    async def run(self, sql: str) -> dict:
        """限制最终结果行数，避免大结果集被一次性读入应用内存。"""
        query = parse_one(sql, read="mysql")
        if not isinstance(query, (exp.Select, exp.SetOperation)):
            raise ValueError("只允许执行查询语句")

        # 给 SQL 加服务端 LIMIT，避免数据库驱动先把完整结果集缓冲到进程内存。
        # 保留用户 SQL 中更小的 LIMIT；更大的 LIMIT 会被安全上限覆盖。
        limit_node = query.args.get("limit")
        requested_limit = None
        if limit_node is not None:
            try:
                requested_limit = int(limit_node.expression.this)
            except (AttributeError, TypeError, ValueError):
                requested_limit = None

        truncated = requested_limit is None or requested_limit > MAX_QUERY_RESULT_ROWS
        effective_limit = (
            min(requested_limit, MAX_QUERY_RESULT_ROWS)
            if requested_limit is not None
            else MAX_QUERY_RESULT_ROWS
        )
        # 对原本更小的 LIMIT 保持原值；需要截断的查询多取一行来判断是否还有后续结果。
        sql_limit = effective_limit + 1 if truncated else requested_limit
        query.set("limit", exp.Limit(expression=exp.Literal.number(sql_limit)))

        result = await self.session.execute(text(query.sql(dialect="mysql")))
        rows = [dict(row) for row in result.mappings().fetchmany(effective_limit + 1)]
        has_more = len(rows) > effective_limit
        return {
            "rows": rows[:effective_limit],
            "truncated": truncated and has_more,
            "row_limit": effective_limit,
        }
