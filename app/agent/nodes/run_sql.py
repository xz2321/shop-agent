"""
SQL 执行节点

负责执行最终 SQL，并记录查询结果。
它是当前 SQL 闭环的结束节点，执行完成后流程进入 END。
"""

from langgraph.runtime import Runtime

from app.agent.context import DataAgentContext
from app.agent.state import DataAgentState
from app.core.log import logger
from app.core.sql_scope import validate_query_scope


async def run_sql(state: DataAgentState, runtime: Runtime[DataAgentContext]):
    """执行 SQL 并产出最终问数结果"""

    writer = runtime.stream_writer
    step = "执行SQL"
    writer({"type": "progress", "step": step, "status": "running"})

    try:
        # 这里拿到的可能是 generate_sql 直接通过校验的 SQL，也可能是 correct_sql 覆盖后的 SQL
        sql = state["sql"]
        allowed_tables = state.get("allowed_tables")
        validate_query_scope(sql, allowed_tables=allowed_tables)
        dw_mysql_repository = runtime.context["dw_mysql_repository"]

        # 真实数据库访问统一封装在仓储层，节点只负责从状态取 SQL 并触发执行
        try:
            result = await dw_mysql_repository.run(sql)
        except Exception as e:
            # 执行阶段错误也交给现有 correct_sql 节点，供 LLM 参考并尝试修复。
            error = str(e)
            logger.info(f"SQL执行失败，准备反馈给修正节点：{error}")
            writer({"type": "progress", "step": step, "status": "retrying"})
            return {"error": error}
        logger.info(
            "SQL执行完成：返回 %s 行，是否截断=%s",
            len(result["rows"]),
            result["truncated"],
        )
        writer({"type": "progress", "step": step, "status": "success"})
        writer({
            "type": "result",
            "data": result["rows"],
            "truncated": result["truncated"],
            "row_limit": result["row_limit"],
        })
        return {"error": None}

    except Exception as e:
        logger.error(f"{step} failed: {e}")
        writer({"type": "progress", "step": step, "status": "error"})
        raise
