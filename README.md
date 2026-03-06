# HiveMind

**Multi-agent parallel orchestration for Claude Code**

HiveMind spawns and coordinates multiple Claude Code instances working in parallel on a shared codebase. A controller agent decomposes your goal into a structured task plan, delegates work to parallel worker agents in isolated git worktrees, and monitors progress through a real-time web dashboard.

```
You --> Dashboard --> Controller Claude Code
                          |-- Worker 1: Claude Code (ui)
                          |-- Worker 2: Claude Code (api)
                          |-- Worker 3: Claude Code (db)
                          '-- Worker 4: Claude Code (tests)
```

## Features

- **Structured task planning** -- Controller generates a dependency-aware task DAG before execution begins
- **Parallel agent execution** -- Multiple Claude Code instances run simultaneously in isolated git worktrees
- **Real-time web dashboard** -- Topology graph, activity feed, agent detail panels, command palette
- **Conductor-style orchestration** -- Per-task timeouts, retry policies (fixed/exponential backoff), wait conditions (`file_exists`, `http_ready`), optional tasks, workflow-level timeouts
- **Concurrency control** -- Configurable max concurrent agents with automatic queuing
- **Agent intervention** -- Pause, resume, kill, restart, or inject prompts into running agents from the dashboard
- **Token tracking** -- Per-agent input/output/cache token counts with context window warnings
- **Run history** -- SQLite-backed history with per-run task breakdowns, cost estimates, and analytics
- **Project memory** -- Persists learnings, issues, and architectural decisions across runs
- **Lifecycle hooks** -- Run custom scripts on build events via `.multi-claude-hooks.json`
- **Review iterations** -- Optional post-build review rounds with automated post-checks
- **File change tracking** -- Monitors file changes per agent with debounced reporting
- **Desktop notifications** -- Native OS notifications on build completion (macOS/Linux)
- **Dual transport** -- WebSocket (primary) with SSE fallback for dashboard communication
- **Emergency stop** -- Kill all agents instantly from the dashboard

## Quick Start

```bash
git clone <repo-url> && cd multi-claude
npm install
node server.cjs
```

Open **http://localhost:3456** in your browser. Enter a goal, choose a model, and click Start.

### CLI Alternative

```bash
node start.cjs
```

## Requirements

- **Node.js 18+**
- **Build tools for native addons** -- `node-pty` and `better-sqlite3` compile from source:
  - **Linux**: `sudo apt install build-essential python3`
  - **macOS**: `xcode-select --install`
  - **Windows**: Visual Studio Build Tools or [windows-build-tools](https://github.com/nicedoc/windows-build-tools)
- **Claude Code CLI** -- installed and authenticated (`claude` command available in PATH)
- **Git** -- required for worktree-based agent isolation

## Configuration

| Environment Variable | Default | Description |
|---|---|---|
| `TMUX_FALLBACK` | unset | Set to `1` to use tmux backend instead of node-pty |

The server listens on port **3456** (defined in `server.cjs` line 30).

### Build Parameters

These are set via the dashboard start form or the `POST /api/start` request body:

| Parameter | Default | Description |
|---|---|---|
| `goal` | -- | Build goal (required) |
| `model` | `sonnet` | Claude model to use (`sonnet`, `opus`, `haiku`) |
| `terminalCount` | `auto` | Number of worker agents, or `auto` for the controller to decide |
| `iterations` | `0` | Improvement iterations after the initial build (0--5) |
| `structured` | `true` | Use structured task planning (`false` falls back to legacy mode) |
| `maxConcurrentAgents` | unlimited | Maximum agents running simultaneously |

## Architecture

HiveMind is a single Node.js process running an HTTP server with WebSocket upgrade. No frameworks -- pure `http`, `ws`, and `better-sqlite3`.

| Module | Lines | Role |
|---|---|---|
| `server.cjs` | 1904 | HTTP server, orchestration engine, workflow state machine, event broadcasting |
| `conductor.cjs` | 530 | Task execution engine: timeouts, retries, wait conditions, concurrency, file watching |
| `terminal-manager.cjs` | 419 | node-pty backend: spawn/stop/signal sessions, buffer management, worktree creation |
| `tmux-control.cjs` | 534 | Fallback tmux backend with the same API surface |
| `task-schema.cjs` | 399 | Task/plan validation, topological sort, worker prompt generation, retry logic |
| `prompts.cjs` | 372 | System prompt and controller/worker prompt generation |
| `jsonl-monitor.cjs` | 307 | JSONL session file monitoring, token tracking, conversation event parsing |
| `database.cjs` | 296 | SQLite history database: runs table, tasks table, analytics queries |
| `start.cjs` | 221 | CLI launcher alternative |
| `memory.cjs` | 134 | Project memory persistence (learnings, issues, decisions) |
| `ws-server.cjs` | 112 | WebSocket server with ping/pong keepalive |
| `hooks.cjs` | 94 | Lifecycle hook runner |
| `state-manager.cjs` | 81 | Workflow state ownership and SSE client management |

### Workflow Phases

1. **Planning** -- Controller generates a structured task plan with dependencies
2. **Build** -- Workers execute tasks in parallel, respecting the dependency DAG
3. **Review** -- Optional review round evaluates the built code
4. **Iteration** -- Optional improvement rounds (up to 5)
5. **Post-checks** -- Automated validation checks
6. **Idle** -- Build complete

## Dashboard

The dashboard is a Preact app using HTM (no build step). Served as static files from `public/`.

### Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl/Cmd + K` | Open command palette |
| `Ctrl/Cmd + H` | Toggle run history panel |
| `Ctrl/Cmd + A` | Toggle analytics panel |
| `Escape` | Close current panel or deselect agent |
| `Space` | Pause/resume selected agent |
| `1`--`9` | Select agent by number |

### Command Palette

The command palette (`Ctrl+K`) provides quick access to:

- Navigate to any agent
- Stop build or emergency stop
- Pause/resume agents
- View workflow summary
- Toggle history and analytics panels

### Topology Graph

The task dependency graph renders as a directed acyclic graph on canvas. Node colors indicate state:

| Color | State |
|---|---|
| Gray | Pending |
| Blue (animated) | In progress |
| Green | Completed |
| Red | Failed |
| Orange | Timed out |
| Yellow | Retrying |
| Purple | Waiting (on condition) |

Click a node to select that agent and view its output, conversation, and file changes.

## API Reference

### REST Endpoints

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/start` | Start a build. Body: `{ goal, model, terminalCount, iterations, structured, maxConcurrentAgents }` |
| `POST` | `/api/stop` | Gracefully stop the current build |
| `POST` | `/api/estop` | Emergency stop: kill all agents immediately |
| `GET` | `/api/status` | Workflow state, phase, sessions, task plan, task status |
| `POST` | `/api/restore` | Restore a crashed agent. Body: `{ name }` |
| `GET` | `/api/agents` | Token and state info for all agents |
| `GET` | `/api/agents/context` | Per-agent context window usage estimates |
| `GET` | `/api/plan` | Current task plan and task status map |
| `GET` | `/api/workflow/summary` | Workflow summary (task counts, durations, retries) |
| `GET` | `/api/history` | List past runs. Query: `?limit=20&offset=0` |
| `GET` | `/api/history/:id` | Details for a specific run |
| `DELETE` | `/api/history/:id` | Delete a run from history |
| `GET` | `/api/analytics` | Aggregate analytics (cost, duration, success rate, model usage) |
| `GET` | `/api/memory` | Project memory data |
| `GET` | `/api/messages` | Inter-agent messages |
| `POST` | `/api/agent/:name/pause` | Pause an agent (SIGSTOP) |
| `POST` | `/api/agent/:name/resume` | Resume an agent (SIGCONT) |
| `POST` | `/api/agent/:name/inject` | Inject a prompt. Body: `{ prompt }` |
| `POST` | `/api/agent/:name/kill` | Kill an agent. Body: `{ restart }` |
| `POST` | `/api/agent/:name/approve` | Approve a gate. Body: `{ response }` |
| `GET` | `/api/agent/:name/tail` | Recent output lines. Query: `?lines=50` |

### WebSocket

Connect to `ws://localhost:3456/ws`. All messages are JSON: `{ event, data }`.

#### Server Events

| Event | Data | Description |
|---|---|---|
| `init` | Full state snapshot | Sent on connection |
| `status` | `{ running, phase, goal }` | Workflow status change |
| `controller` | `{ line }` | Controller output line |
| `terminals` | `{ sessions }` | Active session list update |
| `plan` | `{ plan }` | Task plan received |
| `taskStatus` | `{ taskStatus }` | Task status map update |
| `agentState` | `{ name, state, tokens }` | Per-agent state and token counts |
| `agentConversation` | `{ agent, ... }` | Agent conversation event (tool use, text) |
| `sessionMapped` | `{ name, sessionId }` | Agent mapped to Claude session ID |
| `contextWarning` | `{ agent, ... }` | Agent approaching context limit |
| `intervention` | `{ agent, action, detail }` | Agent intervention performed |
| `fileChange` | Change record | File change in agent worktree |
| `guardrails` | `{ results }` | Guardrail check results |
| `postChecks` | `{ checks }` | Post-build check results |
| `workflowSummary` | Summary object | Workflow completion summary |
| `actionResult` | `{ ok, action, agent }` | Response to a client command |

#### Client Commands

Send JSON: `{ action, agent, ... }`

| Action | Extra Fields | Description |
|---|---|---|
| `pause` | `agent` | Pause an agent |
| `resume` | `agent` | Resume an agent |
| `inject` | `agent`, `prompt` | Send a prompt to an agent |
| `kill` | `agent`, `restart` | Kill an agent (optionally restart) |
| `approve` | `agent`, `response` | Approve a gate |

## Project Structure

```
multi-claude/
  server.cjs              # Main server and orchestration
  conductor.cjs           # Task execution engine
  terminal-manager.cjs    # node-pty terminal backend
  tmux-control.cjs        # tmux fallback backend
  task-schema.cjs         # Plan validation and worker prompts
  prompts.cjs             # Prompt generation
  jsonl-monitor.cjs       # JSONL session monitoring
  state-manager.cjs       # Workflow state and SSE
  database.cjs            # SQLite history DB
  memory.cjs              # Project memory persistence
  hooks.cjs               # Lifecycle hooks
  ws-server.cjs           # WebSocket server
  start.cjs               # CLI launcher
  package.json
  public/
    index.html            # Dashboard entry point
    src/
      app.js              # Root Preact component
      state/
        connection.js     # WebSocket client
        store.js          # State management
        api.js            # REST API client
      components/
        CommandBar.js     # Goal input and controls
        CommandPalette.js # Cmd+K command palette
        TopologyGraph.js  # Task DAG visualization
        AgentDetail.js    # Agent output panel
        ActivityFeed.js   # Event stream
        HistoryView.js    # Run history browser
        AnalyticsPanel.js # Usage analytics
        WorkflowSummary.js
        ConversationView.js
        FileChanges.js
      graph/
        CanvasGraph.js    # Canvas renderer
        layout.js         # DAG layout algorithm
      styles/             # CSS modules
      lib/                # Preact, HTM, utilities
  docs/
    plans/                # Design documents
```

## Development

```bash
# Start the server
node server.cjs

# Start with tmux fallback (if node-pty is unavailable)
TMUX_FALLBACK=1 node server.cjs

# Or use npm scripts
npm start
npm run start:tmux
```

The dashboard requires no build step. Edit files in `public/src/` and refresh the browser.

### Data Storage

| Path | Contents |
|---|---|
| `~/.multi-claude/history.db` | SQLite run history and analytics |
| `.multi-claude-memory.json` | Project memory (in your project directory) |
| `.session-state.json` | Active session state (in the multi-claude directory) |

### Lifecycle Hooks

Create `.multi-claude-hooks.json` in your project directory:

```json
{
  "hooks": {
    "build.started": ["./hooks/notify.sh"],
    "worker.completed": ["./hooks/validate.sh"]
  }
}
```

Hook scripts receive context via environment variables:

- `MULTI_CLAUDE_EVENT` -- event name (e.g. `build.started`)
- `MULTI_CLAUDE_CONTEXT` -- JSON-encoded event context

## License

MIT
