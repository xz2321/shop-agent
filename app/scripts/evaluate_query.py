"""Run the versioned natural-language query evaluation set against the local app."""

import argparse
import asyncio
import json
import math
import time
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
from sqlalchemy import text

from app.clients.mysql_client_manager import dw_mysql_client_manager


ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATASET = ROOT / "data/evaluation/ecommerce_sales_v1.json"
DEFAULT_REPORT = ROOT / "data/evaluation/latest_report.json"


def normalize(value: Any) -> Any:
    if isinstance(value, dict):
        return {str(k): normalize(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [normalize(v) for v in value]
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    # MySQL DECIMAL 列会返回 Decimal，JSON 无法直接序列化，统一转成 float
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, float):
        return round(value, 6)
    if hasattr(value, "item"):
        return normalize(value.item())
    return value


def row_values(row: dict[str, Any]) -> tuple[Any, ...]:
    return tuple(normalize(value) for value in row.values())


def as_number(value: Any) -> float | None:
    """把数字或数字字符串转成 float；无法转换时返回 None。

    SSE 返回的结果经过 JSON 序列化后，MySQL DECIMAL 会以字符串形式到达
    （例如 "622"），而 gold 行是 Decimal/float。若直接比较会误判为不相等，
    因此两侧都先尝试按数值比较。
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float, Decimal)):
        return float(value)
    if isinstance(value, str):
        candidate = value.strip().replace(",", "")
        if not candidate:
            return None
        try:
            return float(candidate)
        except ValueError:
            return None
    return None


def rows_equal(actual: list[dict], expected: list[dict]) -> bool:
    if len(actual) != len(expected):
        return False
    # Gold SQL and generated SQL may label columns differently; compare values by
    # ordinal position and row order, which is significant for ranked results.
    for actual_row, expected_row in zip(actual, expected):
        actual_values = row_values(actual_row)
        expected_values = row_values(expected_row)
        if len(actual_values) != len(expected_values):
            return False
        for left, right in zip(actual_values, expected_values):
            left_number = as_number(left)
            right_number = as_number(right)
            if left_number is not None and right_number is not None:
                if not math.isclose(left_number, right_number, rel_tol=1e-6, abs_tol=1e-4):
                    return False
            elif left != right:
                return False
    return True


async def gold_rows(session, sql: str | None) -> list[dict] | None:
    if not sql:
        return None
    result = await session.execute(text(sql))
    return [dict(row) for row in result.mappings().all()]


async def run_case(client: httpx.AsyncClient, case: dict, knowledge_base_id: str, session) -> dict:
    started = time.perf_counter()
    events: list[dict] = []
    errors: list[str] = []
    result_rows = None
    notices: list[str] = []
    request_error = None
    expected = await gold_rows(session, case.get("gold_sql"))

    try:
        async with client.stream(
            "POST",
            "/api/query",
            json={"query": case["query"], "knowledge_base_id": knowledge_base_id},
            timeout=None,
        ) as response:
            if response.status_code != 200:
                request_error = f"HTTP {response.status_code}"
            else:
                async for line in response.aiter_lines():
                    if not line.startswith("data: "):
                        continue
                    try:
                        event = json.loads(line[6:])
                    except json.JSONDecodeError:
                        continue
                    events.append(event)
                    if event.get("type") == "result":
                        data = event.get("data")
                        result_rows = data if isinstance(data, list) else None
                    elif event.get("type") == "notice":
                        notices.append(str(event.get("message", "")))
                    elif event.get("type") == "error":
                        errors.append(str(event.get("message", "")))
    except Exception as exc:  # preserve the case and report transport/runtime errors
        request_error = f"{type(exc).__name__}: {exc}"

    elapsed = time.perf_counter() - started
    is_refusal_case = bool(case.get("expect_notice"))
    answered = result_rows is not None
    if is_refusal_case:
        passed = bool(notices) and not answered and not errors
        answer_correct = None
    else:
        answer_correct = (
            rows_equal(result_rows, expected)
            if result_rows is not None and expected is not None
            else False
        )
        passed = bool(answer_correct)

    return {
        "id": case["id"],
        "category": case["category"],
        "query": case["query"],
        "elapsed_seconds": round(elapsed, 3),
        "has_result": answered,
        "sql_execution_succeeded": answered and not errors,
        "answer_correct": answer_correct,
        "expected_refusal": is_refusal_case,
        "refusal_correct": passed if is_refusal_case else None,
        "passed": passed and request_error is None,
        "notice": notices,
        "errors": errors,
        "request_error": request_error,
        "actual_rows": result_rows,
        "expected_rows": expected,
        "progress_steps": [
            f"{event.get('step')}:{event.get('status')}"
            for event in events
            if event.get("type") == "progress"
        ],
    }


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--ids", nargs="*", help="Optional case IDs to run")
    args = parser.parse_args()

    dataset = json.loads(args.dataset.read_text(encoding="utf-8"))
    cases = dataset["cases"]
    if args.ids:
        wanted = set(args.ids)
        cases = [case for case in cases if case["id"] in wanted]
        missing = wanted - {case["id"] for case in cases}
        if missing:
            parser.error(f"Unknown case IDs: {', '.join(sorted(missing))}")

    dw_mysql_client_manager.init()
    results = []
    async with dw_mysql_client_manager.session_factory() as gold_session:
        async with httpx.AsyncClient(base_url=args.base_url) as client:
            for index, case in enumerate(cases, start=1):
                print(f"[{index}/{len(cases)}] {case['id']}: {case['query']}", flush=True)
                result = await run_case(
                    client, case, dataset["knowledge_base_id"], gold_session
                )
                results.append(result)
                print(
                    f"  passed={result['passed']} elapsed={result['elapsed_seconds']}s",
                    flush=True,
                )

    answered_cases = [row for row in results if not row["expected_refusal"]]
    refusal_cases = [row for row in results if row["expected_refusal"]]
    exact = sum(row["answer_correct"] is True for row in answered_cases)
    executed = sum(row["sql_execution_succeeded"] for row in answered_cases)
    passed = sum(row["passed"] for row in results)
    report = {
        "dataset": dataset["name"],
        "dataset_version": dataset["version"],
        "knowledge_base_id": dataset["knowledge_base_id"],
        "base_url": args.base_url,
        "case_count": len(results),
        "answer_case_count": len(answered_cases),
        "refusal_case_count": len(refusal_cases),
        "sql_execution_success_rate": executed / len(answered_cases) if answered_cases else None,
        "exact_answer_rate": exact / len(answered_cases) if answered_cases else None,
        "refusal_accuracy": (
            sum(row["refusal_correct"] is True for row in refusal_cases) / len(refusal_cases)
            if refusal_cases else None
        ),
        "overall_pass_rate": passed / len(results) if results else None,
        "average_latency_seconds": (
            round(sum(row["elapsed_seconds"] for row in results) / len(results), 3)
            if results else None
        ),
        "results": results,
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    print(json.dumps({key: value for key, value in report.items() if key != "results"}, ensure_ascii=False, indent=2))
    print(f"Report: {args.report}")
    await dw_mysql_client_manager.close()


if __name__ == "__main__":
    asyncio.run(main())
