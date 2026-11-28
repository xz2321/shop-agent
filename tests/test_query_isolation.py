import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock

from app.core.sql_scope import validate_query_scope
from app.repositories.es.value_es_repository import ValueESRepository
from app.repositories.qdrant.column_qdrant_repository import ColumnQdrantRepository
from app.repositories.qdrant.metric_qdrant_repository import MetricQdrantRepository


class SqlScopeTests(unittest.TestCase):
    def test_allowed_queries(self):
        for sql in [
            "SELECT COUNT(*) FROM orders",
            "SELECT * FROM dw.orders",
            "SELECT * FROM `orders` a JOIN orders b ON a.id=b.id",
            "WITH a AS (SELECT * FROM orders) SELECT * FROM a",
            "SELECT * FROM (SELECT * FROM orders) a",
            "SELECT id FROM orders UNION ALL SELECT id FROM orders",
            "SELECT 'from secret' FROM orders /* join secret */",
        ]:
            with self.subTest(sql=sql):
                validate_query_scope(sql, "orders")

    def test_rejects_scope_escapes(self):
        for sql in [
            "SELECT * FROM orders, secret",
            "SELECT * FROM orders JOIN secret ON 1=1",
            "SELECT * FROM orders WHERE id IN (SELECT id FROM secret)",
            "WITH a AS (SELECT * FROM secret) SELECT * FROM a",
            "WITH orders AS (SELECT * FROM secret) SELECT * FROM orders",
            "SELECT * FROM orders UNION SELECT * FROM secret",
            "SELECT * FROM meta.orders",
            "SELECT * FROM orders; SELECT * FROM secret",
            "DELETE FROM orders",
            "UPDATE orders SET id=1",
            "SELECT * INTO OUTFILE '/tmp/data' FROM orders",
            "SELECT * FROM orders FOR UPDATE",
            "SELECT LOAD_FILE('/etc/passwd')",
            "SELECT SLEEP(10)",
            "",
        ]:
            with self.subTest(sql=sql), self.assertRaises(Exception):
                validate_query_scope(sql, "orders")

    def test_unrestricted_still_read_only(self):
        validate_query_scope("SELECT * FROM orders JOIN products ON 1=1")
        with self.assertRaises(ValueError):
            validate_query_scope("DROP TABLE orders")


class RetrievalTests(unittest.IsolatedAsyncioTestCase):
    async def test_column_filter_precedes_top_k(self):
        client = SimpleNamespace(query_points=AsyncMock(return_value=SimpleNamespace(points=[])))
        await ColumnQdrantRepository(client).search([1.0], dataset="orders")
        query_filter = client.query_points.call_args.kwargs["query_filter"]
        self.assertEqual(query_filter.must[0].match.value, "orders")

    async def test_metric_filter_excludes_cross_table_dependencies(self):
        client = SimpleNamespace(query_points=AsyncMock(return_value=SimpleNamespace(points=[])))
        await MetricQdrantRepository(client).search([1.0], allowed_columns=["orders.amount"])
        query_filter = client.query_points.call_args.kwargs["query_filter"].model_dump(by_alias=True)
        self.assertEqual(query_filter["must"][0]["match"]["any"], ["orders.amount"])
        self.assertEqual(query_filter["must_not"][0]["match"]["except"], ["orders.amount"])
        client.query_points.reset_mock()
        self.assertEqual(await MetricQdrantRepository(client).search([1.0], allowed_columns=[]), [])
        client.query_points.assert_not_called()

    async def test_value_filter_precedes_top_k(self):
        client = SimpleNamespace(search=AsyncMock(return_value={"hits": {"hits": []}}))
        await ValueESRepository(client).search("华东", dataset="orders")
        query = client.search.call_args.kwargs["query"]
        self.assertEqual(query["bool"]["filter"], [{"prefix": {"column_id": "orders."}}])
