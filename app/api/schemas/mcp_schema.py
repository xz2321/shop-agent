"""MCP 客户端接口请求结构。"""

from pydantic import BaseModel, Field


class MCPConnectionSchema(BaseModel):
    server_url: str = Field(min_length=1, max_length=2048)
    token: str | None = Field(default=None, max_length=4096)


class MCPQuerySchema(MCPConnectionSchema):
    query: str = Field(min_length=1, max_length=8000)
    enabled_tools: list[str] = Field(default_factory=list, max_length=64)
