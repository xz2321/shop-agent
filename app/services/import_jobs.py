"""Durable import jobs for the local, single-process application."""

import asyncio
import json
import re
import sqlite3
import uuid
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import text

from app.clients.mysql_client_manager import (
    dw_mysql_client_manager,
    meta_mysql_client_manager,
)

ROOT = Path(__file__).resolve().parents[2] / 'data' / 'imports'


class ImportJobs:
    def __init__(self, root=ROOT):
        self.root = root
        self.tasks = set()
        self.serial = asyncio.Semaphore(1)

    @contextmanager
    def connect(self):
        self.root.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.root / 'jobs.sqlite')
        try:
            with db:
                db.execute('CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
                yield db
        finally:
            db.close()

    def get(self, job_id):
        with self.connect() as db:
            row = db.execute('SELECT data FROM jobs WHERE id=?', (job_id,)).fetchone()
        if not row:
            raise ValueError('导入任务不存在')
        return json.loads(row[0])

    def update(self, job_id, **changes):
        job = self.get(job_id)
        job.update(changes)
        with self.connect() as db:
            db.execute('UPDATE jobs SET data=? WHERE id=?', (json.dumps(job, ensure_ascii=False), job_id))
        return job

    def list(self, all_jobs=False):
        with self.connect() as db:
            query = 'SELECT data FROM jobs ORDER BY rowid DESC' + ('' if all_jobs else ' LIMIT 100')
            return [job for row in db.execute(query) if (job := json.loads(row[0])).get('status') != 'deleted']

    def mark_deleted(self, job_id):
        """Hide a deleted draft's import task without removing its data table."""
        try:
            self.update(job_id, status='deleted', stage='已删除', draft_id=None)
        except ValueError:
            pass

    def create(self, filename, content):
        job_id = uuid.uuid4().hex
        (self.root).mkdir(parents=True, exist_ok=True)
        (self.root / f'{job_id}.xlsx').write_bytes(content)
        job = dict(id=job_id, filename=filename, status='queued', stage='等待导入', processed=0, total=None, tables=[], error=None)
        with self.connect() as db:
            db.execute('INSERT INTO jobs VALUES (?,?)', (job_id, json.dumps(job, ensure_ascii=False)))
        self.launch(job_id)
        return job

    def launch(self, job_id):
        task = asyncio.create_task(self.run(job_id))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def cleanup(self, job):
        # Only names journalled before this attempt's CREATE TABLE are removable.
        async with dw_mysql_client_manager.session_factory() as session:
            for table in job['tables']:
                if not re.fullmatch(r'upload_[a-z0-9_]+', table):
                    raise ValueError('无法确认临时表归属，停止清理')
                await session.execute(text(f'DROP TABLE IF EXISTS `{table}`'))
            await session.commit()

    async def run(self, job_id):
        async with self.serial:
            job = self.update(job_id, status='running', stage='准备导入', error=None)
            try:
                async with meta_mysql_client_manager.session_factory() as session:
                    result = await session.execute(text('SELECT id FROM dataset_draft WHERE id=:id'), {'id': job_id})
                    if result.scalar() is not None:
                        self.update(job_id, status='completed', stage='待审核', draft_id=job_id)
                        return
                await self.cleanup(job)
                self.update(job_id, tables=[], processed=0, total=None)
                from app.api.dependencies import (
                    get_column_qdrant_repository,
                    get_embedding_client,
                    get_excel_import_service,
                    get_metric_qdrant_repository,
                    get_value_es_repository,
                )
                from app.repositories.mysql.dw.dw_mysql_repository import (
                    DWMySQLRepository,
                )
                from app.repositories.mysql.meta.meta_mysql_repository import (
                    MetaMySQLRepository,
                )
                async with meta_mysql_client_manager.session_factory() as meta, dw_mysql_client_manager.session_factory() as dw:
                    service = await get_excel_import_service(
                        MetaMySQLRepository(meta), await get_embedding_client(), DWMySQLRepository(dw),
                        await get_column_qdrant_repository(), await get_metric_qdrant_repository(), await get_value_es_repository(),
                    )
                    async def progress(**data):
                        self.update(job_id, **data)
                    content = await asyncio.to_thread((self.root / f'{job_id}.xlsx').read_bytes)
                    await service.import_file(content, job['filename'], progress=progress, draft_id=job_id)
                self.update(job_id, status='completed', stage='待审核', draft_id=job_id, error=None)
            except Exception as exc:
                error = str(exc)
                try:
                    await self.cleanup(self.get(job_id))
                except Exception as cleanup_error:
                    error += f'；临时表清理未完成，重试时会再次清理：{cleanup_error}'
                self.update(job_id, status='failed', stage='导入失败', error=error)

    def retry(self, job_id):
        job = self.get(job_id)
        if job['status'] not in ('failed', 'interrupted'):
            raise ValueError('仅失败或中断的任务可以重试')
        job = self.update(job_id, status='queued', stage='等待重试', error=None)
        self.launch(job_id)
        return job

    async def start(self):
        # A committed draft is the success marker if the process died before status update.
        for job in self.list(all_jobs=True):
            if job['status'] in ('running', 'queued'):
                try:
                    async with meta_mysql_client_manager.session_factory() as session:
                        result = await session.execute(text('SELECT id FROM dataset_draft WHERE id=:id'), {'id': job['id']})
                        completed = result.scalar() is not None
                    self.update(job['id'], status='completed' if completed else 'interrupted', stage='待审核' if completed else '服务重启，导入中断', draft_id=job['id'] if completed else None)
                except Exception:
                    self.update(job['id'], status='interrupted', stage='导入中断，请恢复数据库后重试')

    async def stop(self):
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)


import_jobs = ImportJobs()
