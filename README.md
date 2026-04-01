# Claude Code Rebuilt

[Chinese](./README_CN.md)

<div align="center">

**A rebuilt, externally runnable version of the Claude Code CLI**

![TypeScript](https://img.shields.io/badge/TS%2FTSX_LOC-479K%2B-3178C6?logo=typescript&logoColor=white)
![Files](https://img.shields.io/badge/src_files-2054-grey)
![Runtime](https://img.shields.io/badge/runtime-Bun-f472b6?logo=bun&logoColor=white)
![UI](https://img.shields.io/badge/UI-React_%2B_Ink-61DAFB?logo=react&logoColor=black)

</div>

## Overview

`claude-code-rebuilt` is an external reconstruction project for Claude Code.

Starting from the available source snapshot, this repository restores the missing engineering layers required to build and run the project, including:

- Root project configuration such as `package.json`, `tsconfig.json`, and `bunfig.toml`
- Runtime and build-time compatibility layers for `bun:bundle` and `MACRO.*`
- Shims for private dependencies that are not available externally
- Reconstructed high-fanout types and compatibility files
- An external feature profile for a runnable build

The goal is to keep the main CLI, REPL, tool system, MCP integration, and skill/plugin paths buildable and runnable in an external environment.

The repository also includes a native OpenAI/Codex provider path, so the rebuilt CLI is no longer limited to Anthropic-only API routing.

## Tech Stack

| Category | Technology |
|---|---|
| Language | TypeScript |
| Runtime | Bun |
| Terminal UI | React + Ink |
| CLI | Commander.js |
| Schema Validation | Zod |
| Protocol | MCP SDK |
| API | Anthropic SDK + native OpenAI/Codex adapter |

## Architecture

### Startup Flow

```mermaid
flowchart TB
  CLI[src/entrypoints/cli.tsx] --> Main[src/main.tsx]
  Main --> REPL[screens/REPL.tsx]
  Main --> QueryEngine[src/QueryEngine.ts]
  QueryEngine --> Query[src/query.ts]
  Query --> Tools[services/tools/*]
  Query --> API[Anthropic API]
  Tools --> Builtin[Built-in Tools]
  Tools --> MCP[MCP Tools]
```

### Core Modules

| Path | Responsibility |
|---|---|
| `src/entrypoints/cli.tsx` | CLI process entrypoint, fast-path handling, startup dispatch |
| `src/main.tsx` | Commander CLI, startup flow, REPL / print mode assembly |
| `src/QueryEngine.ts` | Conversation-level execution engine |
| `src/query.ts` | Core agent loop |
| `src/Tool.ts` | Tool types and execution context |
| `src/tools.ts` | Built-in tool registration, filtering, and assembly |
| `src/commands.ts` | Slash command registry |
| `src/services/mcp/*` | MCP config, connections, resources, and tool integration |
| `src/skills/*` | Skill loading and bundled skills |
| `src/utils/plugins/*` | Plugin commands, skills, and MCP assembly |
| `src/_external/*` | Runtime/build compatibility layer and private dependency shims |

### External Compatibility Layer

The external build mainly depends on the following files:

| Path | Responsibility |
|---|---|
| `bunfig.toml` | Registers preload and enables `.md` text loading |
| `src/_external/preload.ts` | Injects `MACRO.*` and a `bun:bundle` shim at runtime |
| `src/_external/bun-bundle.ts` | Feature map and related type definitions |
| `scripts/build-external.ts` | External bundle build, feature pruning, and `define` injection |
| `src/_external/shims/*` | Placeholder implementations for private packages and NAPI modules |

## Project Structure

```text
.
├─ src/
│  ├─ entrypoints/        # CLI / MCP entrypoints
│  ├─ screens/            # REPL and other main screens
│  ├─ components/         # Terminal UI components
│  ├─ commands/           # Slash commands
│  ├─ tools/              # Built-in tool implementations
│  ├─ services/           # API, MCP, tool execution, compaction, etc.
│  ├─ skills/             # Skill system
│  ├─ plugins/            # Built-in plugins
│  ├─ types/              # Type definitions
│  ├─ utils/              # Shared infrastructure
│  └─ _external/          # External compatibility layer and shims
├─ scripts/
│  └─ build-external.ts   # External build script
├─ package.json
├─ tsconfig.json
└─ bunfig.toml
```

## Getting Started

### 1. Install Bun

This project runs on Bun:

```bash
curl -fsSL https://bun.sh/install | bash
```

### 2. Install Dependencies

```bash
bun install
```

### 3. Configure an API Key

```bash
export ANTHROPIC_API_KEY="sk-ant-..."
```

You can also use the login flow inside the REPL.

For native OpenAI/Codex mode, create a local `.env` from `.env.template` and set `OPENAI_API_KEY`, `OPENAI_MODEL`, and `CLAUDE_CODE_USE_OPENAI=1`.

### 4. Start the CLI

```bash
bun run start
```

## Usage

### Show Version

```bash
bun run start -- --version
```

### Show Help

```bash
bun run start -- --help
```

### One-shot Prompt

```bash
bun run start -- --print "explain this repository"
```

### Start in Bare Mode

```bash
bun run start -- --bare
```

`--bare` minimizes extra startup behavior and is useful for debugging the main execution path.

### Select a Model

```bash
bun run start -- --model sonnet
```

### Pass a System Prompt

```bash
bun run start -- --system-prompt "You are a Go expert"
```

## Build

### Build the External Bundle

```bash
bun run build
```

The default output is `dist/cli.js`.

### Run the Built Artifact

```bash
bun dist/cli.js
bun dist/cli.js --help
```

## Notes

- The repository preserves the main Claude Code structure, but the external build disables many internal-only features.
- `scripts/build-external.ts` enables only a small set of externally runnable features; the rest are removed through feature gates.
- The shims under `src/_external/shims/` exist to keep the project buildable and runnable; they are not complete replacements for internal functionality.
- Native OpenAI/Codex support currently focuses on the main agent loop, core tool calling path, and side-query flow.
- Useful entry files to read first are typically `src/entrypoints/cli.tsx`, `src/main.tsx`, `src/QueryEngine.ts`, `src/query.ts`, `src/tools.ts`, `src/services/mcp/client.ts`, and `scripts/build-external.ts`.

## License

The original Claude Code source code is the intellectual property of Anthropic, PBC.

This repository reconstructs engineering infrastructure around the available source snapshot for research, educational, and archival purposes. It does not include an original Claude Code license and should not be treated as an official release or an authorized commercial derivative.
