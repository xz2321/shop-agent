"""
FastAPI 应用生命周期管理

负责在服务启动时初始化外部客户端，在服务关闭时释放连接资源。
这些客户端是应用级资源，适合在 lifespan 中创建一次并复用，而不是每个请求
重复初始化。
"""

from contextlib import asynccontextmanager

from fastapi import FastAPI
from sqlalchemy import text

from app.clients.embedding_client_manager import embedding_client_manager
from app.clients.es_client_manager import es_client_manager
from app.clients.mysql_client_manager import (
    dw_mysql_client_manager,
    meta_mysql_client_manager,
)
from app.clients.qdrant_client_manager import qdrant_client_manager
from app.services.import_jobs import import_jobs
from app.services.mcp_server import mcp_server
from app.models.session_store import session_store


async def ensure_knowledge_base_columns():
    """兼容已有教学库，添加表到知识库的归属并初始化当前分组。"""
    async with meta_mysql_client_manager.session_factory() as session:
        async with session.begin():
            columns = await session.execute(
                text(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_schema = DATABASE() AND table_name = 'table_info'"
                )
            )
            existing = set(columns.scalars())
            if "knowledge_base_id" not in existing:
                await session.execute(
                    text("ALTER TABLE table_info ADD COLUMN knowledge_base_id VARCHAR(64) NULL")
                )
            if "knowledge_base_name" not in existing:
                await session.execute(
                    text("ALTER TABLE table_info ADD COLUMN knowledge_base_name VARCHAR(128) NULL")
                )
            await session.execute(
                text(
                    "UPDATE table_info SET knowledge_base_id='taobao_behavior', "
                    "knowledge_base_name='淘宝用户行为数据' "
                    "WHERE id='upload_taobao_use_taobao_use_96249ba6248c'"
                )
            )
            await session.execute(
                text(
                    "UPDATE table_info SET knowledge_base_id='ecommerce_sales', "
                    "knowledge_base_name='电商销售数据' WHERE knowledge_base_id IS NULL"
                )
            )


@asynccontextmanager
async def lifespan(app: FastAPI):
    """管理应用启动和关闭两个阶段的外部资源"""

    session_store.initialize()

    # 启动阶段：先建立各类外部服务客户端，后续依赖函数会从 manager 中取已初始化对象
    qdrant_client_manager.init()
    embedding_client_manager.init()
    es_client_manager.init()
    meta_mysql_client_manager.init()
    dw_mysql_client_manager.init()
    await ensure_knowledge_base_columns()
    await import_jobs.start()

    # MCP 子应用挂载后不会自动运行子应用 lifespan，由宿主应用管理会话任务组。
    async with mcp_server.session_manager.run():
        # yield 之前是启动逻辑，yield 之后是关闭逻辑；中间阶段由 FastAPI 正常处理请求
        yield
    await import_jobs.stop()

    # 关闭阶段：按应用级资源统一释放连接，避免进程退出前留下未关闭的网络连接
    await qdrant_client_manager.close()
    await es_client_manager.close()
    await meta_mysql_client_manager.close()
    await dw_mysql_client_manager.close()
