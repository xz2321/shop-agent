"""Validate generated queries before EXPLAIN and again before execution."""

from sqlglot import exp, parse
from sqlglot.optimizer.scope import traverse_scope


def validate_query_scope(
    sql: str, dataset: str | None = None, allowed_tables: list[str] | None = None
) -> None:
    statements = parse(sql, read="mysql")
    if len(statements) != 1 or not isinstance(statements[0], (exp.Select, exp.SetOperation)):
        raise ValueError("仅允许执行一条 SELECT 查询")
    query = statements[0]
    for node in query.walk():
        if isinstance(node, (exp.Into, exp.Lock, exp.DML, exp.DDL, exp.Command)):
            raise ValueError("不允许写入、导出或锁定数据")
        if isinstance(node, exp.Func) and node.sql_name() == "ANONYMOUS":
            if node.name.upper() in {"LOAD_FILE", "SLEEP", "BENCHMARK", "GET_LOCK"}:
                raise ValueError("不允许此函数")
    for scope in traverse_scope(query):
        for _, source in scope.selected_sources.values():
            if isinstance(source, exp.Table):
                if not isinstance(source.this, exp.Identifier):
                    raise ValueError("不允许动态表源")
                if source.catalog or (source.db and source.db != "dw"):
                    raise ValueError("只能查询 dw 业务数据库")
                if allowed_tables is not None and source.name not in allowed_tables:
                    raise ValueError("SQL 引用了当前知识库范围以外的数据表")
                if allowed_tables is None and dataset and source.name != dataset:
                    raise ValueError(f"当前仅允许查询数据集 {dataset}")
