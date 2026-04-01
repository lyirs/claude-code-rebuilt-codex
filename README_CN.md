# Claude Code Rebuilt

[English](./README.md)

<div align="center">

**一个可在外部环境中运行的 Claude Code CLI 重建版本**

![TypeScript](https://img.shields.io/badge/TS%2FTSX_LOC-479K%2B-3178C6?logo=typescript&logoColor=white)
![Files](https://img.shields.io/badge/src_files-2054-grey)
![Runtime](https://img.shields.io/badge/runtime-Bun-f472b6?logo=bun&logoColor=white)
![UI](https://img.shields.io/badge/UI-React_%2B_Ink-61DAFB?logo=react&logoColor=black)

</div>

## 概览

`claude-code-rebuilt` 是一个面向外部环境的 Claude Code 重建项目。

仓库以现有源码快照为基础，补齐了项目运行和构建所需的工程层，包括：

- 根级工程配置，如 `package.json`、`tsconfig.json`、`bunfig.toml`
- `bun:bundle` 与 `MACRO.*` 的运行时和构建时兼容层
- 外部不可用私有依赖的 shim
- 缺失的高扇出类型与兼容文件
- 可用于外部环境的 feature profile

目标是让核心 CLI、REPL、工具系统、MCP 集成，以及技能和插件主路径能够在外部环境中构建和运行。

仓库现在也补上了原生 OpenAI/Codex provider 路径，因此运行时不再只能依赖 Anthropic 单一 API 路由。

## 技术栈

| 类别 | 技术 |
|---|---|
| 语言 | TypeScript |
| 运行时 | Bun |
| 终端 UI | React + Ink |
| CLI | Commander.js |
| Schema 校验 | Zod |
| 协议 | MCP SDK |
| API | Anthropic SDK + 原生 OpenAI/Codex 适配层 |

## 架构

### 启动流程

```mermaid
flowchart TB
  CLI[src/entrypoints/cli.tsx] --> Main[src/main.tsx]
  Main --> REPL[screens/REPL.tsx]
  Main --> QueryEngine[src/QueryEngine.ts]
  QueryEngine --> Query[src/query.ts]
  Query --> Tools[services/tools/*]
  Query --> API[Anthropic API]
  Tools --> Builtin[内置工具]
  Tools --> MCP[MCP 工具]
```

### 核心模块

| 路径 | 作用 |
|---|---|
| `src/entrypoints/cli.tsx` | CLI 进程入口、fast path 处理、启动分发 |
| `src/main.tsx` | Commander CLI、启动流程、REPL / print 模式装配 |
| `src/QueryEngine.ts` | 会话级执行引擎 |
| `src/query.ts` | 核心 agent loop |
| `src/Tool.ts` | Tool 类型定义与执行上下文 |
| `src/tools.ts` | 内置工具注册、过滤与组装 |
| `src/commands.ts` | Slash command 注册表 |
| `src/services/mcp/*` | MCP 配置、连接、资源与工具接入 |
| `src/skills/*` | 技能加载与内置技能 |
| `src/utils/plugins/*` | 插件命令、技能与 MCP 装配 |
| `src/_external/*` | 运行时 / 构建时兼容层与私有依赖 shims |

### 外部兼容层

外部可运行版本主要依赖以下文件：

| 路径 | 作用 |
|---|---|
| `bunfig.toml` | 注册 preload，并启用 `.md` 文本加载 |
| `src/_external/preload.ts` | 在运行时注入 `MACRO.*` 与 `bun:bundle` shim |
| `src/_external/bun-bundle.ts` | feature map 与相关类型定义 |
| `scripts/build-external.ts` | 外部 bundle 构建、feature 裁剪与 `define` 注入 |
| `src/_external/shims/*` | 私有包和 NAPI 模块的占位实现 |

## 项目结构

```text
.
├─ src/
│  ├─ entrypoints/        # CLI / MCP 入口
│  ├─ screens/            # REPL 等主界面
│  ├─ components/         # 终端 UI 组件
│  ├─ commands/           # Slash commands
│  ├─ tools/              # 内置工具实现
│  ├─ services/           # API、MCP、工具执行、压缩等服务层
│  ├─ skills/             # 技能系统
│  ├─ plugins/            # 内建插件
│  ├─ types/              # 类型定义
│  ├─ utils/              # 通用基础设施
│  └─ _external/          # 外部兼容层与 shims
├─ scripts/
│  └─ build-external.ts   # 外部版构建脚本
├─ package.json
├─ tsconfig.json
└─ bunfig.toml
```

## 快速开始

### 1. 安装 Bun

项目使用 Bun 运行：

```bash
curl -fsSL https://bun.sh/install | bash
```

### 2. 安装依赖

```bash
bun install
```

### 3. 配置 API Key

```bash
export ANTHROPIC_API_KEY="sk-ant-..."
```

也可以在 REPL 中使用登录流程。

如果你想使用原生 OpenAI/Codex 模式，可以基于 `.env.template` 创建本地 `.env`，并设置 `OPENAI_API_KEY`、`OPENAI_MODEL` 与 `CLAUDE_CODE_USE_OPENAI=1`。

### 4. 启动 CLI

```bash
bun run start
```

## 使用方法

### 查看版本

```bash
bun run start -- --version
```

### 查看帮助

```bash
bun run start -- --help
```

### 单次执行提示词

```bash
bun run start -- --print "explain this repository"
```

### 以 Bare 模式启动

```bash
bun run start -- --bare
```

`--bare` 会尽量减少附加启动行为，适合调试主执行链路。

### 指定模型

```bash
bun run start -- --model sonnet
```

### 传入系统提示词

```bash
bun run start -- --system-prompt "You are a Go expert"
```

## 构建

### 构建外部版 Bundle

```bash
bun run build
```

默认输出为 `dist/cli.js`。

### 运行构建产物

```bash
bun dist/cli.js
bun dist/cli.js --help
```

## 说明

- 仓库保留了 Claude Code 的主结构，但外部版会关闭大量内部专用 feature。
- `scripts/build-external.ts` 只启用少量可在外部运行的 feature，其余路径通过 feature gate 裁剪。
- `src/_external/shims/` 下的占位实现用于保证项目可构建、可运行，不等同于内部功能的完整复刻。
- 原生 OpenAI/Codex 适配当前主要覆盖主 agent loop、核心工具调用链路，以及 side query 流程。
- 推荐优先阅读的文件通常是：`src/entrypoints/cli.tsx`、`src/main.tsx`、`src/QueryEngine.ts`、`src/query.ts`、`src/tools.ts`、`src/services/mcp/client.ts`、`scripts/build-external.ts`。

## License

Claude Code 原始源码的知识产权归 Anthropic, PBC 所有。

本仓库围绕现有源码快照重建了工程基础设施，仅用于研究、教育和归档目的。仓库不附带原始 Claude Code 的授权，不应被视为官方发行版，也不应被视为可商业使用的授权衍生版本。
