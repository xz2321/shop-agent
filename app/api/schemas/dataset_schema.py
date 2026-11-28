"""
数据集导入、审核与草稿管理接口的数据结构定义

上传阶段返回并持久化「待审核草稿」，前端据此展示和编辑；确认阶段把
校正后的表、字段与指标元数据回传，后端先清理旧元数据再重建，实现覆盖更新。
"""

from typing import Literal

from pydantic import BaseModel, Field, model_validator

from app.services.metadata_rules import is_behavior


class KnowledgeBaseRenameSchema(BaseModel):
    name: str = Field(min_length=1, max_length=128)

    @model_validator(mode="after")
    def normalize_name(self):
        self.name = self.name.strip()
        if not self.name:
            raise ValueError("知识库名称不能为空")
        return self


class ColumnDraft(BaseModel):
    """单个字段的审核草稿"""

    name: str
    role: Literal['dimension', 'measure', 'primary_key', 'foreign_key']
    role_reviewed: bool = False
    encoding_reviewed: bool = False
    description: str = ""
    aliases: list[str] = []
    sync: bool = False
    # 以下字段仅用于前端展示，不参与知识库构建
    sourceName: str = ""
    type: str = ""


class TableDraft(BaseModel):
    """单张表及其字段的审核草稿"""

    name: str
    role: str = "fact"
    description: str = ""
    columns: list[ColumnDraft]
    # 以下字段仅用于前端展示，不参与知识库构建
    sheet: str = ""
    rows: int = 0


class MetricDraft(BaseModel):
    """单个指标的审核草稿"""

    name: str
    source: Literal['llm', 'rule', 'manual', 'unknown'] = 'unknown'
    edited: bool = False
    description: str = ""
    aliases: list[str] = []
    relevant_columns: list[str] = []


class DatasetConfirmSchema(BaseModel):
    """`/api/datasets/confirm` 请求体"""

    draft_id: str | None = None
    knowledge_base_id: str | None = None
    knowledge_base_name: str | None = None
    tables: list[TableDraft]
    metrics: list[MetricDraft] = []

    @model_validator(mode='after')
    def validate_review(self):
        valid = {f'{table.name}.{col.name}' for table in self.tables for col in table.columns}
        if not valid:
            raise ValueError('请至少选择一张有字段的数据表')
        for table in self.tables:
            for col in table.columns:
                if is_behavior(col.sourceName or col.name) and (not col.encoding_reviewed or not col.description.strip()):
                    raise ValueError('请核对行为编码含义并勾选确认；不清楚时请明确填写编码含义未知')
        seen = set()
        for metric in self.metrics:
            metric.name = metric.name.strip()
            if not metric.name or len(metric.name) > 128 or not metric.description.strip() or not metric.relevant_columns:
                raise ValueError('指标须填写名称、计算口径并选择依赖字段（名称最多128字）')
            if not set(metric.relevant_columns) <= valid:
                raise ValueError('指标引用了当前审核范围以外的字段')
            owners = {col.rsplit('.', 1)[0] for col in metric.relevant_columns}
            key = (tuple(sorted(owners)), metric.name)
            if key in seen:
                raise ValueError('同一数据表内的指标名称不能重复')
            seen.add(key)
        return self
