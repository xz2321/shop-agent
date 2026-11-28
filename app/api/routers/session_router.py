"""HTTP endpoints for SQLite-backed chat session history."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException

from app.api.schemas.session_schema import SessionSnapshot
from app.models.session_store import SessionStore, session_store

session_router = APIRouter(prefix="/api/sessions", tags=["sessions"])


def get_session_store() -> SessionStore:
    return session_store


@session_router.get("")
def get_sessions(
    store: Annotated[SessionStore, Depends(get_session_store)],
):
    try:
        return store.load()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"读取会话失败：{exc}") from exc


@session_router.put("")
def save_sessions(
    snapshot: SessionSnapshot,
    store: Annotated[SessionStore, Depends(get_session_store)],
):
    try:
        store.save(snapshot.model_dump())
        return {"status": "ok"}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"保存会话失败：{exc}") from exc
