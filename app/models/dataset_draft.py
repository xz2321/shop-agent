"""
`dataset_draft` ORM 模型

保存上传后待审核的元数据草稿，让用户可以在确认前反复打开和编辑，
确认建库后草稿仍保留，便于后续继续修正元数据并覆盖更新。
"""

from sqlalchemy import String
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from app.models.base import Base


class DatasetDraftMySQL(Base):
    """数据集元数据草稿表对应的 ORM 模型"""

    __tablename__ = "dataset_draft"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, comment="草稿编号")
    data: Mapped[dict | list | None] = mapped_column(JSON, comment="草稿内容")
