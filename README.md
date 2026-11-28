<div align="center">

# 电商问数 · Shopkeeper Agent

**基于 LangGraph 的 NL2SQL 智能问数系统**：混合检索 → 多阶段推理 → SQL 生成 · 校验 · 修正 · 执行 → SSE 流式返回

![LangGraph](https://img.shields.io/badge/LangGraph-Agentic%20Workflow-1C3C3C?style=flat)
![FastAPI](https://img.shields.io/badge/FastAPI-SSE-009688?style=flat&logo=fastapi&logoColor=white)
![Qdrant](https://img.shields.io/badge/Qdrant-Vector%20Search-DC244C?style=flat)
![Elasticsearch](https://img.shields.io/badge/Elasticsearch-Full--text-005571?style=flat&logo=elasticsearch&logoColor=white)
![React](https://img.shields.io/badge/React%2019-Vite-61DAFB?style=flat&logo=react&logoColor=black)
![License](https://img.shields.io/badge/License-MIT-3DA639?style=flat)

</div>

> **来源说明**：本项目基于 [didilili/shopkeeper-agent](https://github.com/didilili/shopkeeper-agent) 二次开发。原项目是《AI 智能体实战速成指南》的配套实战源码（MIT 协议）。我在其基础上补充了知识库与数据集管理、Excel 导入、MCP 双向接入、会话持久化、评测集，以及一次完整的前端重构。原始 LICENSE 与版权声明已保留。

![首页](docs/images/screenshots/home.png)

## 它解决什么问题

业务同学不写 SQL，数据同学也记不住全部表结构、字段含义、指标口径和真实取值。把问题直接丢给大模型，典型失败是四件事：**表选错、字段选错、指标口径理解错、SQL 幻觉**。

这个项目的做法是 **先检索、再推理、最后生成**：

1. 把数仓的元数据整理成可检索的知识库（表 / 字段 / 指标 / 字段真实取值）
2. 用户提问后，先抽取关键词，再从字段、指标、取值三个方向并行召回
3. 把召回结果合并、裁剪成一份明确的上下文，交给模型生成 SQL
4. SQL 先做语法与作用域校验，再执行；失败则带着报错自动修正（最多 2 次）
5. 全程通过 SSE 把每一步进度推给前端，最后返回结果表

## 界面

同一个网页在桌面与窄屏下的表现（无独立移动端 App）：

| 桌面（1440px） | 窄屏（390px） |
| --- | --- |
| ![问数结果](docs/images/screenshots/result.png) | ![窄屏效果](docs/images/screenshots/result-narrow.png) |

| 知识库管理 | 导入内容审核 |
| --- | --- |
| ![知识库管理](docs/images/screenshots/dialog-dataset.png) | ![审核](docs/images/screenshots/dialog-review.png) |

| MCP 工具连接 | 回复中的 Markdown 表格 |
| --- | --- |
| ![MCP](docs/images/screenshots/dialog-mcp.png) | ![Markdown](docs/images/screenshots/markdown.png) |

## 主要能力

**检索层**

- 元数据知识库：表、字段、指标、字段指标关系落 MySQL；字段与指标语义落 Qdrant；字段真实取值落 Elasticsearch
- 一个字段拆成 `name` / `description` / `alias:*` 多个向量点，提高同义问法的召回率
- 三路并行召回 + LLM 查询扩展（字段、指标、取值各有一套扩展提示词）
- 字段取值走 ES + IK 分词，解决"华北 / 华北大区"这类条件值与存储值不一致的问题

**编排层**

- LangGraph 状态图，14 个节点：并行扇出 → 扇入合并 → 条件分支
- `State` 只放业务数据，`Context` 放仓储与客户端，两者严格分离
- SQL 闭环：生成 → `sqlglot` 作用域校验 → `EXPLAIN` → 执行；校验或执行失败都回到同一个修正节点，最多重试 2 次
- 上下文充分性检查：检索不到对应表或指标时直接说明缺什么，不硬编 SQL
- 一条 SQL 只允许 `SELECT`，禁止 DML/DDL/`INTO`/`LOCK` 与危险函数，并可按知识库限定可用表

**数据接入**

- 知识库 / 数据集管理：一个知识库可包含多张表
- Excel 导入：上传后自动推断字段类型、描述、别名与业务指标，进入草稿审核，确认后才写入知识库
- 导入任务后台执行，支持进度、失败重试与草稿续审

**对外集成**

- **MCP 服务端**：把问数能力与知识库列表暴露成 MCP 工具，供其他 Agent 调用
- **MCP 客户端**：可连接外部 MCP 服务，选择工具后由模型自主完成多轮工具调用

**工程与前端**

- SSE 事件协议（`progress` / `result` / `notice` / `error`），前端按步骤实时渲染
- 会话持久化（SQLite），刷新后继续
- `request_id` 贯穿日志，便于排查一次问数的完整链路
- 前端：统一设计令牌、执行流程时间线、结果表（数字千分位 / 右对齐）、Markdown 渲染、响应式布局

## 架构

![系统架构](docs/images/shopkeeper-agent-system-architecture.svg)

```text
浏览器 ──POST /api/query──▶ FastAPI ──▶ LangGraph ──┬─▶ Jieba 关键词抽取
                            │  SSE 流式返回          ├─▶ MySQL   元数据 / 教学数仓
                            │                        ├─▶ Qdrant  字段 / 指标向量
                            ▼                        ├─▶ ES      字段真实取值
                        React 前端                    ├─▶ TEI     bge-large-zh-v1.5
                                                      └─▶ LLM    SQL 生成与修正
```

## 技术栈

| 模块 | 技术 | 作用 |
| --- | --- | --- |
| 智能体编排 | LangGraph | 多阶段问数工作流、并行召回、条件分支 |
| 模型接入 | LangChain | LLM 与 Embedding 调用封装 |
| 向量检索 | Qdrant | 字段与指标的语义召回 |
| 全文检索 | Elasticsearch + IK | 字段真实取值的关键词召回 |
| 元数据 / 数仓 | MySQL + SQLAlchemy | 结构化元数据与模拟教学数仓 |
| Embedding | TEI + BAAI/bge-large-zh-v1.5 | 文本向量化 |
| 后端 | FastAPI | 查询接口、依赖注入、生命周期管理 |
| 流式协议 | SSE | 节点进度与结果实时返回 |
| SQL 安全 | sqlglot | 单条 SELECT 校验、表白名单、危险操作拦截 |
| 前端 | React 19 + Vite + Tailwind | 对话式问数界面 |
| 工具协议 | MCP | 服务端暴露能力 + 客户端调用外部工具 |
| 会话存储 | SQLite | 会话与消息持久化 |
| 依赖管理 | uv / pnpm | Python 与前端依赖 |

## 目录结构

```text
shopkeeper-agent/
├── app/
│   ├── agent/            # LangGraph 图、状态、上下文与各节点
│   ├── api/              # FastAPI 路由、依赖注入、生命周期、请求结构
│   ├── clients/          # MySQL / Qdrant / ES / Embedding 客户端管理
│   ├── core/             # 日志、request_id、SQL 作用域校验
│   ├── entities/         # 业务实体
│   ├── models/           # SQLAlchemy ORM、草稿与会话存储
│   ├── prompt/           # Prompt 加载
│   ├── repositories/     # MySQL / Qdrant / ES 数据访问层
│   ├── scripts/          # 知识库构建、评测脚本
│   └── services/         # 元数据构建、Excel 导入、MCP、问数服务
├── conf/                 # app_config.yaml、meta_config.yaml
├── data/evaluation/      # 版本化评测集
├── docker/               # Compose、MySQL 初始化 SQL、ES 插件、Embedding 挂载
├── docs/images/          # 架构图与界面截图
├── frontend/             # React + Vite + Tailwind 前端
├── prompts/              # SQL 生成、修正、过滤等提示词
├── tests/                # 导入、元数据审核、查询隔离测试
├── main.py               # FastAPI 入口
└── pyproject.toml
```

## 快速开始

### 1. 环境

- Python `>= 3.14`、[uv](https://docs.astral.sh/uv/)
- Docker 与 Docker Compose
- Node.js 18+ 与 pnpm

### 2. 安装依赖

```bash
git clone https://github.com/xz2321/shop-agent.git
cd shop-agent
uv sync
```

### 3. 配置模型

```bash
cp .env.example .env
```

把 `.env` 里的 `LLM_API_KEY` 换成真实密钥。默认接 DeepSeek：

```yaml
llm:
  model_name: deepseek-v4-pro
  api_key: ${oc.env:LLM_API_KEY}
  base_url: https://api.deepseek.com
```

需要换模型时改 [conf/app_config.yaml](conf/app_config.yaml) 的 `model_name` 与 `base_url`（兼容 OpenAI 协议即可）。

### 4. 准备 Embedding 模型

```bash
uv run hf download BAAI/bge-large-zh-v1.5 --local-dir docker/embedding/bge-large-zh-v1.5
```

模型体积较大，已在 `.gitignore` 中排除，需要本地下载。

### 5. 启动基础服务

```bash
docker compose -f docker/docker-compose.yaml up -d
```

| 服务 | 端口 |
| --- | --- |
| MySQL（元数据库 + 教学数仓） | `3307` |
| Qdrant | `6333` |
| Elasticsearch | `9200` |
| Kibana | `5601` |
| Embedding (TEI) | `8081` |

> Embedding 服务首次启动需要加载模型，CPU 环境下可能要几分钟到半小时，日志出现 `Ready` 后才可检索。

### 6. 构建元数据知识库

```bash
uv run python -m app.scripts.build_meta_knowledge -c conf/meta_config.yaml
```

会把表字段写入 MySQL、字段与指标向量写入 Qdrant、字段真实取值写入 Elasticsearch。

### 7. 启动后端

```bash
uv run uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

> Windows 下如果直接用 `fastapi dev main.py` 报 `UnicodeEncodeError: 'gbk' codec ...`，是控制台编码问题（CLI 启动时会打印 emoji）。先 `chcp 65001`，或像上面这样直接用 uvicorn。

接口：`POST http://127.0.0.1:8000/api/query`，文档：`http://127.0.0.1:8000/docs`

### 8. 启动前端

```bash
cd frontend
pnpm install
pnpm dev
```

默认 `http://127.0.0.1:5173`，通过 Vite 代理把 `/api` 转发到 8000。

## 评测

`data/evaluation/ecommerce_sales_v1.json` 是一份版本化评测集，每个用例包含自然语言问题与 `gold_sql`，按查询结果比对而不是 SQL 字符串：

```bash
uv run python -m app.scripts.evaluate_query --base-url http://127.0.0.1:8000
```

可只跑指定用例：

```bash
uv run python -m app.scripts.evaluate_query --ids group_region_gmv rank_top_products
```

报告默认写入 `data/evaluation/latest_report.json`（已加入 `.gitignore`）。

## 与上游教程版的差异

- 新增知识库 / 数据集管理，问数可按知识库限定范围
- 新增 Excel 导入与草稿审核流程，支持后台导入任务与失败重试
- 新增 MCP 服务端与客户端
- 新增 SQLite 会话持久化
- 新增 SQL 作用域校验（sqlglot）、上下文充分性检查、自动修正重试上限
- 新增评测集与评测脚本
- 前端完全重写：设计令牌、执行流程时间线、结果表、Markdown 渲染、响应式

## 能力边界

这个项目关注"把智能问数的完整链路讲清楚、跑起来"，没有覆盖生产治理能力：

- 用户登录、角色与数据权限（当前只有知识库级别的表范围约束）
- 多租户隔离、配额与限流
- SQL 审核白名单之外的成本估算与慢查询治理
- 多轮追问改写、长期记忆
- 监控告警、链路追踪平台与灰度发布
- 完整的自动化回归与线上评测体系

## 致谢

- 原始项目：[didilili/shopkeeper-agent](https://github.com/didilili/shopkeeper-agent)
- 教程体系：[ai-agents-from-zero](https://github.com/didilili/ai-agents-from-zero)
- 本项目基于尚硅谷「大模型智能体掌柜问数」项目的思路整理与扩展

## License

[MIT](LICENSE)，原始版权归原作者所有。
