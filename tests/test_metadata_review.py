import unittest

from pydantic import ValidationError

from app.api.schemas.dataset_schema import DatasetConfirmSchema
from app.services.metadata_rules import metric_identity, prepare_review


class MetadataReviewTests(unittest.TestCase):
    def test_old_behavior_draft_is_conservative(self):
        draft = {'tables': [{'columns': [
            {'name': 'user_id', 'role': 'measure'},
            {'name': 'behavior_type', 'role': 'measure', 'description': '1表示购买'},
            {'name': 'amount', 'role': 'measure'},
        ]}], 'metrics': [{'name': 'legacy'}]}
        result = prepare_review(draft)
        columns = result['tables'][0]['columns']
        self.assertEqual([c['role'] for c in columns], ['dimension', 'dimension', 'measure'])
        self.assertNotIn('1表示购买', columns[1]['description'])
        self.assertEqual(result['metrics'][0]['source'], 'unknown')

    def test_human_review_survives_reopening(self):
        column = {'name': 'behavior_type', 'role': 'dimension', 'description': '含义未知', 'role_reviewed': True, 'encoding_reviewed': True}
        prepare_review({'tables': [{'columns': [column]}]})
        self.assertEqual(column['description'], '含义未知')

    def test_metric_identity_is_scoped_and_stable(self):
        self.assertNotEqual(metric_identity('用户数', ['a.user_id']), metric_identity('用户数', ['b.user_id']))
        self.assertEqual(metric_identity('用户数', ['a.user_id']), metric_identity('用户数', ['a.user_id', 'a.time']))
        self.assertLessEqual(len(metric_identity('用户数', ['a.user_id'])), 64)

    def test_confirmation_requires_encoding_review_and_valid_dependencies(self):
        table = {'name': 'a', 'columns': [{'name': 'behavior_type', 'role': 'dimension', 'description': '含义未知'}]}
        with self.assertRaises(ValidationError):
            DatasetConfirmSchema(tables=[table])
        table['columns'][0]['encoding_reviewed'] = True
        metric = {'name': '次数', 'description': 'COUNT(*)，记录条数', 'relevant_columns': ['a.behavior_type'], 'source': 'manual'}
        self.assertEqual(DatasetConfirmSchema(tables=[table], metrics=[metric]).metrics[0].source, 'manual')
        with self.assertRaises(ValidationError):
            DatasetConfirmSchema(tables=[table], metrics=[metric, metric])
        metric['relevant_columns'] = ['b.behavior_type']
        with self.assertRaises(ValidationError):
            DatasetConfirmSchema(tables=[table], metrics=[metric])
