import asyncio
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from app.services.import_jobs import ImportJobs


class ImportJobTests(unittest.IsolatedAsyncioTestCase):
    async def test_restart_recovers_committed_draft_and_marks_other_job_interrupted(self):
        with tempfile.TemporaryDirectory() as root:
            manager = ImportJobs(Path(root))
            with patch.object(manager, 'launch'):
                interrupted = manager.create('first.xlsx', b'content')
                completed = manager.create('second.xlsx', b'content')
            manager.update(interrupted['id'], status='running')
            session = AsyncMock()
            session.execute.side_effect = [SimpleNamespace(scalar=lambda: completed['id']), SimpleNamespace(scalar=lambda: None)]
            factory = MagicMock()
            factory.return_value.__aenter__ = AsyncMock(return_value=session)
            factory.return_value.__aexit__ = AsyncMock(return_value=False)
            with patch('app.services.import_jobs.meta_mysql_client_manager.session_factory', factory):
                await ImportJobs(Path(root)).start()
            self.assertEqual(manager.get(completed['id'])['status'], 'completed')
            self.assertEqual(manager.get(interrupted['id'])['status'], 'interrupted')

    async def test_cleanup_only_drops_journalled_upload_tables(self):
        manager = ImportJobs()
        session = AsyncMock()
        factory = MagicMock()
        factory.return_value.__aenter__ = AsyncMock(return_value=session)
        factory.return_value.__aexit__ = AsyncMock(return_value=False)
        with patch('app.services.import_jobs.dw_mysql_client_manager.session_factory', factory):
            await manager.cleanup({'tables': ['upload_test_abc']})
            self.assertEqual(str(session.execute.call_args.args[0]), 'DROP TABLE IF EXISTS `upload_test_abc`')
            session.execute.reset_mock()
            with self.assertRaises(ValueError):
                await manager.cleanup({'tables': ['fact_order']})
            session.execute.assert_not_called()

    async def test_persistence_and_retry_deduplication(self):
        with tempfile.TemporaryDirectory() as root:
            manager = ImportJobs(Path(root))
            with patch.object(manager, 'launch') as launch:
                job = manager.create('test.xlsx', b'file-content')
                self.assertEqual(launch.call_count, 1)
                manager.update(job['id'], status='failed', tables=['upload_test_abc'])
                restored = ImportJobs(Path(root))
                self.assertEqual(restored.get(job['id'])['tables'], ['upload_test_abc'])
                with patch.object(restored, 'launch'):
                    restored.retry(job['id'])
                    with self.assertRaises(ValueError):
                        restored.retry(job['id'])
                self.assertEqual((Path(root) / f"{job['id']}.xlsx").read_bytes(), b'file-content')

    async def test_background_work_survives_creator_return(self):
        with tempfile.TemporaryDirectory() as root:
            manager = ImportJobs(Path(root))
            gate = asyncio.Event()
            async def work(job_id):
                await gate.wait()
                manager.update(job_id, status='completed')
            with patch.object(manager, 'run', work):
                job = manager.create('test.xlsx', b'content')
                self.assertEqual(job['status'], 'queued')
                gate.set()
                await asyncio.gather(*manager.tasks)
                self.assertEqual(manager.get(job['id'])['status'], 'completed')
