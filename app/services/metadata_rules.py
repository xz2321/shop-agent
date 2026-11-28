"""Conservative metadata suggestions and stable metric identities."""

import re
import uuid


def is_categorical(name: str) -> bool:
    return bool(re.search(r"(^|_)(id|type|category|code|status)$|编号|编码|类目|类别|类型|状态|标识|订单号|单号|sku", name, re.I))


def is_behavior(name: str) -> bool:
    return bool(re.search(r"behavior|行为类型|行为编码", name, re.I))


def metric_identity(name: str, columns: list[str]) -> str:
    tables = sorted({column.rsplit('.', 1)[0] for column in columns})
    return uuid.uuid5(uuid.NAMESPACE_URL, 'shopkeeper:metric:' + '|'.join(tables) + ':' + name).hex


def prepare_review(draft: dict) -> dict:
    for table in draft.get('tables', []):
        for column in table.get('columns', []):
            name = column.get('sourceName') or column['name']
            if not column.get('role_reviewed') and is_categorical(name):
                column['role'] = 'dimension'
            if is_behavior(name) and not column.get('encoding_reviewed'):
                column['description'] = '行为类型编码；具体编码含义尚未确认，不得推断浏览、收藏、加购或购买的对应关系。'
                column['encoding_reviewed'] = False
    for metric in draft.get('metrics', []):
        metric.setdefault('source', 'unknown')
        metric.setdefault('edited', False)
    return draft
