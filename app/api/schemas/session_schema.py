"""Request and response models for persisted chat sessions."""

from typing import Any

from pydantic import BaseModel, Field


class ChatSessionRecord(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    title: str = Field(default="新会话", max_length=256)
    updatedAt: int = 0
    dataset: str = ""
    messages: list[dict[str, Any]] = Field(default_factory=list)


class SessionSnapshot(BaseModel):
    sessions: list[ChatSessionRecord] = Field(default_factory=list)
    activeSessionId: str = ""
