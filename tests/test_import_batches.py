import unittest

from app.services.excel_import_service import INSERT_BATCH_SIZE, _read_row_batch


class ImportBatchTests(unittest.TestCase):
    def test_multiple_batches_preserve_rows_and_skip_blanks(self):
        count = INSERT_BATCH_SIZE * 2 + 3
        def rows():
            yield (None, "")
            for index in range(count):
                yield (index, f"订单{index}")
            yield (None, "")

        iterator = rows()
        received = 0
        sizes = []
        while batch := _read_row_batch(iterator, 3):
            sizes.append(len(batch))
            for row in batch:
                self.assertEqual(row, {"v0": received, "v1": f"订单{received}", "v2": None})
                received += 1
        self.assertEqual(sizes, [INSERT_BATCH_SIZE, INSERT_BATCH_SIZE, 3])
        self.assertEqual(received, count)
