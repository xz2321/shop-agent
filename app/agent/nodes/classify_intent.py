"""问题意图识别节点，避免闲聊或无关问题进入 SQL 工作流。"""

import re

from langgraph.runtime import Runtime

from app.agent.context import DataAgentContext
from app.agent.state import DataAgentState

DATA_TERMS = re.compile(
    r"统计|查询|查一下|分析|多少|总额|销售额|订单|销量|成交|GMV|AOV|金额|数量|占比|排名|趋势|平均|最大|最小|同比|环比|利润|收入|成本|用户|客户|商品|产品|地区|品牌|品类|会员|日期|增长|复购|转化"
    , re.IGNORECASE,
)


async def classify_intent(state: DataAgentState, runtime: Runtime[DataAgentContext]):
    """用轻量规则做入口分流；电商数据问题才进入后续检索和 SQL 生成。"""

    writer = runtime.stream_writer
    step = "识别问题意图"
    writer({"type": "progress", "step": step, "status": "running"})
    query = state["query"].strip()
    is_data_query = bool(DATA_TERMS.search(query))
    if is_data_query:
        writer({"type": "progress", "step": step, "status": "success"})
        return {"intent": "data_query"}

    writer({"type": "progress", "step": step, "status": "success"})
    writer({
        "type": "result",
        "data": {"message": "这个问题看起来不是电商数据查询，请换成关于订单、销售额、销量或商品等数据的问题。"},
    })
    return {"intent": "other"}
