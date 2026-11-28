"""Excel 数据集上传、审核与草稿管理接口。"""

import asyncio
import re
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile

from app.api.dependencies import get_excel_import_service, get_meta_mysql_repository
from app.api.schemas.dataset_schema import DatasetConfirmSchema, KnowledgeBaseRenameSchema
from app.conf.meta_config import ColumnConfig, MetricConfig, TableConfig
from app.repositories.mysql.meta.meta_mysql_repository import MetaMySQLRepository
from app.services.excel_import_service import MAX_FILE_SIZE, ExcelImportService
from app.services.import_jobs import import_jobs

dataset_router = APIRouter(prefix="/api/datasets", tags=["datasets"])


@dataset_router.get("")
async def list_datasets(
    repository: Annotated[MetaMySQLRepository, Depends(get_meta_mysql_repository)],
):
    return [
        {"name": table.name, "description": table.description, "role": table.role}
        for table in await repository.list_tables()
    ]


@dataset_router.get("/knowledge-bases")
async def list_knowledge_bases(
    repository: Annotated[MetaMySQLRepository, Depends(get_meta_mysql_repository)],
):
    """列出知识库及其包含的表。"""
    return await repository.list_knowledge_bases()


@dataset_router.patch("/knowledge-bases/{knowledge_base_id}")
async def rename_knowledge_base(
    knowledge_base_id: str,
    payload: KnowledgeBaseRenameSchema,
    repository: Annotated[MetaMySQLRepository, Depends(get_meta_mysql_repository)],
):
    """重命名知识库内的所有表记录，并拒绝与其他知识库重名。"""
    try:
        async with repository.session.begin():
            current_name = await repository.get_knowledge_base_name(knowledge_base_id)
            if current_name is None:
                raise HTTPException(status_code=404, detail="知识库不存在")
            if await repository.knowledge_base_name_exists(payload.name, excluding_id=knowledge_base_id):
                raise HTTPException(status_code=409, detail="知识库名称已存在，请使用其他名称")
            await repository.rename_knowledge_base(knowledge_base_id, payload.name)
        return {"id": knowledge_base_id, "name": payload.name}
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"重命名知识库失败：{exc}") from exc


@dataset_router.post("/upload", status_code=202)
async def upload_dataset(
    file: Annotated[UploadFile, File(description="Excel .xlsx 文件")],
):
    try:
        content = await file.read(MAX_FILE_SIZE + 1)
        filename = file.filename or 'dataset.xlsx'
        if not filename.lower().endswith('.xlsx') or not content or len(content) > MAX_FILE_SIZE:
            raise ValueError('请上传非空 .xlsx 文件，大小不超过 100 MB')
        return import_jobs.create(filename, content)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"导入失败：{exc}") from exc
    finally:
        await file.close()


@dataset_router.get('/jobs')
async def list_import_jobs():
    return import_jobs.list()


@dataset_router.post('/jobs/{job_id}/retry', status_code=202)
async def retry_import_job(job_id: str):
    try:
        return import_jobs.retry(job_id)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@dataset_router.get("/drafts")
async def list_drafts(
    service: Annotated[ExcelImportService, Depends(get_excel_import_service)],
):
    return await service.list_drafts()


@dataset_router.get("/drafts/{draft_id}")
async def get_draft(
    draft_id: str,
    service: Annotated[ExcelImportService, Depends(get_excel_import_service)],
):
    draft = await service.get_draft(draft_id)
    # Older completed import jobs may have their draft row removed while the
    # imported table remains. Reconstruct the review draft from that table so
    # users can continue reviewing without uploading the workbook again.
    if draft is None:
        try:
            job = import_jobs.get(draft_id)
        except ValueError:
            job = None
        if job and job.get("tables"):
            recovered = await service.get_table_meta(job["tables"][0])
            if recovered is not None:
                recovered["filename"] = job.get("filename") or recovered.get("filename", "")
                await service.meta_mysql_repository.session.rollback()
                async with service.meta_mysql_repository.session.begin():
                    await service.meta_mysql_repository.save_draft(draft_id, recovered)
                draft = recovered
        if draft is None and job:
            import_jobs.update(
                draft_id,
                status="failed",
                stage="草稿不可恢复",
                error="草稿和对应数据表均不存在，请重新上传文件",
            )
    if draft is None:
        raise HTTPException(status_code=404, detail="草稿不存在")
    return {"draft_id": draft_id, **draft}


@dataset_router.delete("/drafts/{draft_id}")
async def delete_draft(
    draft_id: str,
    service: Annotated[ExcelImportService, Depends(get_excel_import_service)],
):
    await service.delete_draft(draft_id)
    import_jobs.mark_deleted(draft_id)
    return {"status": "ok"}


@dataset_router.post("/confirm")
async def confirm_dataset(
    payload: DatasetConfirmSchema,
    service: Annotated[ExcelImportService, Depends(get_excel_import_service)],
):
    tables = [
        TableConfig( 
            name=table.name,
            role=table.role,
            description=table.description,
            columns=[
                ColumnConfig(
                    name=column.name,
                    role=column.role,
                    description=column.description,
                    alias=column.aliases,
                    sync=column.sync,
                )
                for column in table.columns
            ],
        )
        for table in payload.tables
    ]
    metrics = [
        MetricConfig(
            name=metric.name,
            description=metric.description,
            relevant_columns=metric.relevant_columns,
            alias=metric.aliases,
        )
        for metric in payload.metrics
    ] or None
    draft_data = payload.model_dump(exclude={"draft_id"})

    try:
        knowledge_base_id = payload.knowledge_base_id
        knowledge_base_name = (payload.knowledge_base_name or "").strip()
        repository = service.meta_mysql_repository
        if knowledge_base_id and knowledge_base_name:
            current_name = await repository.get_knowledge_base_name(knowledge_base_id)
            if await repository.knowledge_base_name_exists(
                knowledge_base_name,
                excluding_id=knowledge_base_id if current_name is not None else None,
            ):
                raise HTTPException(status_code=409, detail="知识库名称已存在，请使用其他名称")
            await repository.session.rollback()
        source_content = None
        if payload.draft_id and re.fullmatch(r"[a-f0-9]{32}", payload.draft_id):
            source_path = import_jobs.root / f"{payload.draft_id}.xlsx"
            if source_path.exists():
                source_content = await asyncio.to_thread(source_path.read_bytes)
        await service.confirm(
            tables,
            metrics,
            payload.draft_id or uuid.uuid4().hex,
            draft_data,
            payload.knowledge_base_id,
            payload.knowledge_base_name,
            source_content,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"建立知识库失败：{exc}") from exc
    return {"status": "ok"}


@dataset_router.get("/{table_id}/meta")
async def get_table_meta(
    table_id: str,
    service: Annotated[ExcelImportService, Depends(get_excel_import_service)],
):
    meta = await service.get_table_meta(table_id)
    if meta is None:
        raise HTTPException(status_code=404, detail="表不存在")
    return meta


@dataset_router.delete("/{table_id}")
async def delete_table(
    table_id: str,
    service: Annotated[ExcelImportService, Depends(get_excel_import_service)],
):
    try:
        deleted = await service.delete_table(table_id)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"删除失败：{exc}") from exc
    if not deleted:
        raise HTTPException(status_code=404, detail="表不存在")
    return {"status": "ok"}
