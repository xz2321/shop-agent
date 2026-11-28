"""判断当前召回上下文是否足以回答问题，避免把解释文本伪装成 SQL。"""

import yaml
from langchain_core.output_parsers import JsonOutputParser
from langchain_core.prompts import PromptTemplate
from langgraph.runtime import Runtime

from app.agent.context import DataAgentContext
from app.agent.llm import llm
from app.agent.state import DataAgentState
from app.core.log import logger
from app.prompt.prompt_loader import load_prompt


async def check_context_sufficiency(
    state: DataAgentState, runtime: Runtime[DataAgentContext]
):
    """让模型对照问题与已过滤的表/指标上下文做充分性判断。"""

    writer = runtime.stream_writer
    step = "检查上下文充分性"
    writer({"type": "progress", "step": step, "status": "running"})

    try:
        table_infos = state.get("table_infos", [])
        metric_infos = state.get("metric_infos", [])
        if not table_infos:
            message = "当前问答范围没有检索到可用数据表，请切换到包含相关数据的知识库后重试。"
            writer({"type": "progress", "step": step, "status": "success"})
            return {
                "context_sufficient": False,
                "context_message": message,
                "missing_context": ["可用数据表"],
            }

        prompt = PromptTemplate(
            template=load_prompt("check_context_sufficiency"),
            input_variables=["query", "knowledge_base", "table_infos", "metric_infos"],
        )
        chain = prompt | llm | JsonOutputParser()
        assessment = await chain.ainvoke(
            {
                "query": state["query"],
                "knowledge_base": state.get("knowledge_base_name") or "全部知识库",
                "table_infos": yaml.dump(table_infos, allow_unicode=True, sort_keys=False),
                "metric_infos": yaml.dump(metric_infos, allow_unicode=True, sort_keys=False),
            }
        )

        sufficient = assessment.get("sufficient") is True
        missing = assessment.get("missing", [])
        message = str(assessment.get("message", "")).strip()
        if not sufficient and not message:
            details = "、".join(str(item) for item in missing) or "回答问题所需的字段或指标"
            message = f"当前上下文缺少{details}，请切换到包含相关信息的知识库后重试。"

        logger.info(
            f"上下文充分性检查完成：sufficient={sufficient}, missing={missing}"
        )
        writer({"type": "progress", "step": step, "status": "success"})
        return {
            "context_sufficient": sufficient,
            "context_message": message,
            "missing_context": missing,
        }
    except Exception as e:
        logger.error(f"{step} failed: {e}")
        writer({"type": "progress", "step": step, "status": "error"})
        raise
