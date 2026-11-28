"""把项目现有的知识库与问数能力发布为 Streamable HTTP MCP 服务。"""

import json
from contextlib import asynccontextmanager

from mcp.server.fastmcp import FastMCP

from app.clients.embedding_client_manager import embedding_client_manager
from app.clients.es_client_manager import es_client_manager
from app.clients.mysql_client_manager import (
    dw_mysql_client_manager,
    meta_mysql_client_manager,
)
from app.clients.qdrant_client_manager import qdrant_client_manager
from app.repositories.es.value_es_repository import ValueESRepository
from app.repositories.mysql.dw.dw_mysql_repository import DWMySQLRepository
from app.repositories.mysql.meta.meta_mysql_repository import MetaMySQLRepository
from app.repositories.qdrant.column_qdrant_repository import ColumnQdrantRepository
from app.repositories.qdrant.metric_qdrant_repository import MetricQdrantRepository
from app.services.query_service import QueryService

mcp_server = FastMCP(
    "Shopkeeper Analytics",
    instructions="电商数仓问数工具。通过问数工具查询指定知识库中的数据。",
    streamable_http_path="/mcp",
)
mcp_app = mcp_server.streamable_http_app()


@asynccontextmanager
async def query_service_scope():
    """为一次 MCP 调用复用现有 QueryService 和请求级数据库 Session。"""

    async with (
        meta_mysql_client_manager.session_factory() as meta_session,
        dw_mysql_client_manager.session_factory() as dw_session,
    ):
        yield QueryService(
            meta_mysql_repository=MetaMySQLRepository(meta_session),
            embedding_client=embedding_client_manager.client,
            dw_mysql_repository=DWMySQLRepository(dw_session),
            column_qdrant_repository=ColumnQdrantRepository(qdrant_client_manager.client),
            metric_qdrant_repository=MetricQdrantRepository(qdrant_client_manager.client),
            value_es_repository=ValueESRepository(es_client_manager.client),
        )


@mcp_server.tool()
async def ask_analytics_question(question: str, knowledge_base_id: str | None = None) -> str:
    """使用项目的问数 Agent 查询数据。可选 knowledge_base_id 用于限定知识库范围。"""

    async with query_service_scope() as service:
        async for frame in service.query(question, knowledge_base_id):
            payload = json.loads(frame.removeprefix("data:").strip())
            if payload.get("type") == "result":
                return json.dumps(
                    {
                        "rows": payload.get("data", []),
                        "truncated": payload.get("truncated", False),
                        "row_limit": payload.get("row_limit"),
                    },
                    ensure_ascii=False,
                    default=str,
                )
            if payload.get("type") == "notice":
                return str(payload.get("message", "当前上下文不足以回答该问题。"))
            if payload.get("type") == "error":
                raise ValueError(str(payload.get("message", "问数执行失败")))
    return "问数流程结束，但没有返回结果。"


@mcp_server.tool()
async def list_knowledge_bases() -> str:
    """列出当前系统已创建的知识库及其包含的数据表。"""

    async with meta_mysql_client_manager.session_factory() as session:
        repositories = MetaMySQLRepository(session)
        values = await repositories.list_knowledge_bases()
        return json.dumps(values, ensure_ascii=False, default=str)
