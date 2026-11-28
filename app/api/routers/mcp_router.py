"""MCP 客户端接口：发现 MCP 工具并以 SSE 运行工具调用对话。"""

import json

from fastapi import APIRouter, HTTPException
from starlette.responses import StreamingResponse

from app.api.schemas.mcp_schema import MCPConnectionSchema, MCPQuerySchema
from app.services.mcp_client_service import list_mcp_tools, stream_mcp_query

mcp_router = APIRouter(prefix="/api/mcp", tags=["MCP Client"])


@mcp_router.post("/tools")
async def get_mcp_tools(connection: MCPConnectionSchema):
    try:
        return {"tools": await list_mcp_tools(connection.server_url, connection.token)}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@mcp_router.post("/query")
async def query_with_mcp(request: MCPQuerySchema):
    async def events():
        try:
            async for event in stream_mcp_query(
                request.query,
                request.server_url,
                request.token,
                request.enabled_tools,
            ):
                yield f"data: {json.dumps(event, ensure_ascii=False, default=str)}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'message': str(exc)}, ensure_ascii=False)}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")
