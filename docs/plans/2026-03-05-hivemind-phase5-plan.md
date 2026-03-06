# HiveMind Phase 5 — Multi-Model Agents & Advanced Features

**Date:** 2026-03-05
**Branch:** `feature/hivemind-phase5`
**Approach:** Multi-model agent support as foundation, then high-impact user-facing features, then extensibility

## Scope

Phase 5 transforms HiveMind from a Claude-only orchestrator into a heterogeneous AI agent platform. The system will orchestrate Claude, Gemini, and Codex agents simultaneously, with each task in a plan specifying which model runs it. This is the highest-impact architectural change, as it unlocks model-specific strengths (e.g., Gemini for vision tasks, Codex for code generation, Claude for reasoning) and enables cost optimization by routing simpler tasks to cheaper models.

On top of multi-model support, Phase 5 delivers the remaining HiveMind vision features: embedded terminals, intelligent graph layout, historical analysis, live branching, and a plugin system.

**In scope:**
- Multi-model agent support (Claude, Gemini, Codex) with AgentAdapter abstraction
- xterm.js terminal emulator in Agent Detail Panel
- elkjs graph layout for complex DAGs (10+ nodes)
- Compare mode (side-by-side run metrics from SQLite history)
- Replay mode with timeline scrubber
- Plugin/extension system (lifecycle hooks, custom panels, agent runtimes)
- Agent branching/forking (duplicate state, try alternative prompts)

**Deferred (Phase 6+ / community):**
- Token bidding system (agents negotiate context limits) — needs real-world multi-model usage data
- Structured pub/sub with Redis adapter — only needed for multi-machine deployments
- Docker isolation per agent — optional hardening, low demand until multi-tenant

## Architecture Decisions

| Decision | Rationale |
|----------|-----------|
| AgentAdapter interface pattern | Clean abstraction: each model CLI has its own adapter handling launch, prompt formatting, output parsing. New models added by implementing one class |
| Adapters in `adapters/` directory | Separation of concerns: `claude-adapter.cjs`, `gemini-adapter.cjs`, `codex-adapter.cjs`. Easy to add more |
| Per-task `model` field in plan schema | Task-level granularity: `{ name: "api", model: "gemini", ... }`. Default falls back to workflow-level model. Conductor routes to correct adapter |
| Output parser per adapter (not per monitor) | JsonlMonitor currently parses Claude JSONL. Each adapter provides its own `parseOutput()` method. Monitor delegates to adapter |
| Keep "multi-claude" package name | Backward compat. Add subtitle: "Multi-Claude / HiveMind — Multi-Model AI Agent Orchestrator" |
| xterm.js via CDN/vendored ESM | Zero-build-step philosophy. WebSocket transport from Phase 4 |
| elkjs for layout, not replacing Canvas renderer | elkjs computes positions; Canvas/SVG renders them |
| Compare/Replay backed by SQLite | Phase 4 SQLite history. No new persistence layer |
| Plugin system as EventEmitter + dynamic import | Lightweight, no IPC |
| Branching via pty fork + state snapshot | Duplicate worktree, spawn new pty with modified prompt |

---

## Milestone 1: Multi-Model Agent Support (TOP PRIORITY)

**Goal:** Enable heterogeneous agent orchestration where each task can specify which AI model (Claude, Gemini, Codex) runs it. The system discovers installed CLIs, routes tasks to the correct adapter, and normalizes output from each model into a common format.

### Task 1: AgentAdapter interface + ClaudeAdapter

**File:** `adapters/agent-adapter.cjs` (new, ~50 lines) + `adapters/claude-adapter.cjs` (new, ~120 lines)

**Interface:**
```js
/**
 * AgentAdapter — abstract interface for AI model CLI integrations.
 * Each adapter knows how to launch, prompt, and parse output for one model.
 */
class AgentAdapter {
  constructor(options = {}) {
    this.name = 'unknown';        // 'claude', 'gemini', 'codex'
    this.displayName = 'Unknown';
    this.available = false;       // set by detect()
    this.cliPath = null;
  }

  /** Check if the CLI is installed and accessible. */
  async detect() { throw new Error('Not implemented'); }

  /**
   * Build the shell command to launch this model in a pty session.
   * @param {Object} opts - { model, workDir, dangerouslySkipPermissions }
   * @returns {string} shell command to execute
   */
  buildLaunchCommand(opts) { throw new Error('Not implemented'); }

  /**
   * Build the shell command to resume a crashed session.
   * @param {string} sessionId
   * @returns {string} shell command
   */
  buildResumeCommand(sessionId) { throw new Error('Not implemented'); }

  /**
   * Format a task prompt for this model's expected input style.
   * @param {string} rawPrompt - the generic worker prompt
   * @param {Object} task - the task definition
   * @returns {string} model-specific prompt
   */
  formatPrompt(rawPrompt, task) { return rawPrompt; }

  /**
   * Parse a line of output from this model's session file.
   * Returns normalized events: { type, content, tokens, ... } or null if unparseable.
   * @param {string} line - raw output line
   * @returns {Object|null} normalized event
   */
  parseOutputLine(line) { throw new Error('Not implemented'); }

  /**
   * Get the session file search pattern for this model.
   * Claude: ~/.claude/projects/<encoded-path>/*.jsonl
   * Gemini: session files in a different location
   * Codex: different format entirely
   * @param {string} workDir
   * @returns {{ dir: string, pattern: string, format: string }}
   */
  getSessionFileInfo(workDir) { throw new Error('Not implemented'); }

  /**
   * Extract token usage from a parsed message.
   * @param {Object} msg - parsed message object
   * @returns {{ input: number, output: number, cacheRead: number, cacheCreation: number } | null}
   */
  extractTokenUsage(msg) { return null; }

  /**
   * Get cost per token for this model variant.
   * @param {string} modelVariant - e.g. 'sonnet', 'opus', 'flash', 'pro'
   * @returns {{ inputPer1k: number, outputPer1k: number }}
   */
  getCostRates(modelVariant) { return { inputPer1k: 0, outputPer1k: 0 }; }
}
```

**ClaudeAdapter** (extracts existing Claude-specific logic):
```js
class ClaudeAdapter extends AgentAdapter {
  constructor() {
    super();
    this.name = 'claude';
    this.displayName = 'Claude';
  }

  async detect() {
    try {
      execSync('which claude', { encoding: 'utf-8', timeout: 5000 });
      this.cliPath = 'claude';
      this.available = true;
    } catch (_) {
      this.available = false;
    }
    return this.available;
  }

  buildLaunchCommand({ model = 'sonnet', dangerouslySkipPermissions = true }) {
    const flags = dangerouslySkipPermissions ? '--dangerously-skip-permissions' : '';
    return `claude ${flags} --model ${model}`;
  }

  buildResumeCommand(sessionId) {
    return `claude --resume "${sessionId}" --dangerously-skip-permissions`;
  }

  formatPrompt(rawPrompt, task) {
    // Claude Code accepts prompts directly — no special formatting needed
    return rawPrompt;
  }

  parseOutputLine(line) {
    // Existing JSONL parsing logic extracted from JsonlMonitor._processLine()
    try {
      const msg = JSON.parse(line);
      return this._normalizeMessage(msg);
    } catch (_) {
      return null;
    }
  }

  _normalizeMessage(msg) {
    if (msg.type === 'assistant' && msg.message) {
      const stopReason = msg.message.stop_reason;
      let state = 'active';
      if (stopReason === 'tool_use') state = 'tool_use';
      else if (stopReason) state = 'idle';

      return {
        type: 'assistant',
        state,
        usage: msg.message.usage || {},
        content: msg.message.content || [],
        raw: msg,
      };
    }
    if (msg.type === 'system' && msg.subtype === 'turn_duration') {
      return { type: 'turn_complete', durationMs: msg.duration_ms || (msg.duration_seconds ? msg.duration_seconds * 1000 : 0) };
    }
    return { type: msg.type, raw: msg };
  }

  getSessionFileInfo(workDir) {
    const encoded = workDir.replace(/[/\\]/g, '-');
    return {
      dir: path.join(os.homedir(), '.claude', 'projects', encoded),
      pattern: '*.jsonl',
      format: 'jsonl',
    };
  }

  extractTokenUsage(msg) {
    const usage = msg.usage || {};
    return {
      input: usage.input_tokens || 0,
      output: usage.output_tokens || 0,
      cacheRead: usage.cache_read_input_tokens || 0,
      cacheCreation: usage.cache_creation_input_tokens || 0,
    };
  }

  getCostRates(modelVariant) {
    const rates = {
      'sonnet': { inputPer1k: 0.003, outputPer1k: 0.015 },
      'opus': { inputPer1k: 0.015, outputPer1k: 0.075 },
      'haiku': { inputPer1k: 0.00025, outputPer1k: 0.00125 },
    };
    return rates[modelVariant] || rates['sonnet'];
  }
}
```

### Task 2: GeminiAdapter

**File:** `adapters/gemini-adapter.cjs` (new, ~150 lines)

```js
class GeminiAdapter extends AgentAdapter {
  constructor() {
    super();
    this.name = 'gemini';
    this.displayName = 'Gemini';
  }

  async detect() {
    try {
      execSync('which gemini', { encoding: 'utf-8', timeout: 5000 });
      this.cliPath = 'gemini';
      this.available = true;
    } catch (_) {
      this.available = false;
    }
    return this.available;
  }

  buildLaunchCommand({ model = 'gemini-2.5-pro', dangerouslySkipPermissions = true }) {
    // Gemini CLI uses --yolo for auto-approve (equivalent to --dangerously-skip-permissions)
    // and -o stream-json for structured output
    const approvalFlag = dangerouslySkipPermissions ? '--yolo' : '';
    return `gemini ${approvalFlag} -m ${model}`;
  }

  buildResumeCommand(sessionId) {
    return `gemini --resume "${sessionId}" --yolo`;
  }

  formatPrompt(rawPrompt, task) {
    // Gemini CLI accepts prompts similarly to Claude.
    // Wrap in explicit structure for better Gemini compliance.
    return rawPrompt;
  }

  parseOutputLine(line) {
    // Gemini CLI with -o stream-json outputs JSON lines
    // Format: { type: "text"|"tool_call"|"tool_result"|"thinking", ... }
    // Without stream-json, output is plain text — fall back to heuristic parsing
    try {
      const msg = JSON.parse(line);
      return this._normalizeGeminiMessage(msg);
    } catch (_) {
      // Plain text output — treat as text content
      if (line.trim()) {
        return { type: 'text', content: line, state: 'active' };
      }
      return null;
    }
  }

  _normalizeGeminiMessage(msg) {
    // Gemini stream-json format normalization
    if (msg.type === 'text' || msg.type === 'modelTurn') {
      return {
        type: 'assistant',
        state: 'active',
        content: [{ type: 'text', text: msg.text || msg.content || '' }],
        usage: msg.usage || {},
        raw: msg,
      };
    }
    if (msg.type === 'toolCall' || msg.type === 'tool_call') {
      return {
        type: 'assistant',
        state: 'tool_use',
        content: [{ type: 'tool_use', name: msg.name || msg.toolName, input: msg.args || msg.input }],
        usage: {},
        raw: msg,
      };
    }
    if (msg.type === 'toolResult' || msg.type === 'tool_result') {
      return {
        type: 'tool_result',
        content: [{ type: 'tool_result', content: msg.output || msg.content }],
        raw: msg,
      };
    }
    if (msg.type === 'thinking') {
      return {
        type: 'assistant',
        state: 'active',
        content: [{ type: 'thinking', thinking: msg.text || msg.content || '' }],
        usage: {},
        raw: msg,
      };
    }
    return { type: msg.type || 'unknown', raw: msg };
  }

  getSessionFileInfo(workDir) {
    // Gemini CLI stores sessions in ~/.gemini/sessions/ or project-local
    return {
      dir: path.join(os.homedir(), '.gemini', 'sessions'),
      pattern: '*.json',
      format: 'gemini-session',
    };
  }

  extractTokenUsage(msg) {
    const usage = msg.usage || {};
    return {
      input: usage.promptTokenCount || usage.input_tokens || 0,
      output: usage.candidatesTokenCount || usage.output_tokens || 0,
      cacheRead: usage.cachedContentTokenCount || 0,
      cacheCreation: 0,
    };
  }

  getCostRates(modelVariant) {
    const rates = {
      'gemini-2.5-pro': { inputPer1k: 0.00125, outputPer1k: 0.01 },
      'gemini-2.5-flash': { inputPer1k: 0.000075, outputPer1k: 0.0003 },
      'gemini-2.0-flash': { inputPer1k: 0.0001, outputPer1k: 0.0004 },
    };
    return rates[modelVariant] || rates['gemini-2.5-flash'];
  }
}
```

### Task 3: CodexAdapter

**File:** `adapters/codex-adapter.cjs` (new, ~130 lines)

```js
class CodexAdapter extends AgentAdapter {
  constructor() {
    super();
    this.name = 'codex';
    this.displayName = 'Codex';
  }

  async detect() {
    try {
      execSync('which codex', { encoding: 'utf-8', timeout: 5000 });
      this.cliPath = 'codex';
      this.available = true;
    } catch (_) {
      this.available = false;
    }
    return this.available;
  }

  buildLaunchCommand({ model = 'o3', dangerouslySkipPermissions = true }) {
    // Codex CLI uses --full-auto for sandboxed auto-execution
    // or --dangerously-bypass-approvals-and-sandbox for full auto
    const approvalFlag = dangerouslySkipPermissions
      ? '--dangerously-bypass-approvals-and-sandbox'
      : '--full-auto';
    return `codex ${approvalFlag}`;
  }

  buildResumeCommand(sessionId) {
    return `codex resume --last --dangerously-bypass-approvals-and-sandbox`;
  }

  formatPrompt(rawPrompt, task) {
    // Codex expects prompts as the first argument or via stdin
    // No special reformatting needed — it handles markdown well
    return rawPrompt;
  }

  parseOutputLine(line) {
    // Codex outputs are primarily terminal text (not structured JSON by default)
    // Parse terminal output heuristically
    try {
      const msg = JSON.parse(line);
      return this._normalizeCodexMessage(msg);
    } catch (_) {
      // Plain text — detect state from patterns
      if (line.includes('Thinking...') || line.includes('Planning...')) {
        return { type: 'assistant', state: 'active', content: [{ type: 'thinking', thinking: line }] };
      }
      if (line.includes('Running:') || line.includes('Executing:')) {
        return { type: 'assistant', state: 'tool_use', content: [{ type: 'tool_use', name: 'bash', input: { command: line } }] };
      }
      if (line.trim()) {
        return { type: 'text', content: line, state: 'active' };
      }
      return null;
    }
  }

  _normalizeCodexMessage(msg) {
    // Handle structured Codex output if available
    return {
      type: msg.type || 'unknown',
      state: msg.type === 'function_call' ? 'tool_use' : 'active',
      content: msg.content ? [{ type: 'text', text: msg.content }] : [],
      usage: msg.usage || {},
      raw: msg,
    };
  }

  getSessionFileInfo(workDir) {
    return {
      dir: path.join(os.homedir(), '.codex', 'sessions'),
      pattern: '*.jsonl',
      format: 'codex-jsonl',
    };
  }

  extractTokenUsage(msg) {
    const usage = msg.usage || {};
    return {
      input: usage.prompt_tokens || usage.input_tokens || 0,
      output: usage.completion_tokens || usage.output_tokens || 0,
      cacheRead: usage.prompt_tokens_details?.cached_tokens || 0,
      cacheCreation: 0,
    };
  }

  getCostRates(modelVariant) {
    const rates = {
      'o3': { inputPer1k: 0.01, outputPer1k: 0.04 },
      'o4-mini': { inputPer1k: 0.00110, outputPer1k: 0.0044 },
      'gpt-4.1': { inputPer1k: 0.002, outputPer1k: 0.008 },
    };
    return rates[modelVariant] || rates['o4-mini'];
  }
}
```

### Task 4: AdapterRegistry + auto-detection

**File:** `adapters/registry.cjs` (new, ~80 lines)

```js
const { ClaudeAdapter } = require('./claude-adapter.cjs');
const { GeminiAdapter } = require('./gemini-adapter.cjs');
const { CodexAdapter } = require('./codex-adapter.cjs');

class AdapterRegistry {
  constructor() {
    this._adapters = new Map();
    this._defaultAdapter = 'claude';
  }

  /**
   * Detect all available model CLIs and register their adapters.
   * Called once at server startup.
   */
  async detectAll() {
    const adapters = [
      new ClaudeAdapter(),
      new GeminiAdapter(),
      new CodexAdapter(),
    ];

    for (const adapter of adapters) {
      await adapter.detect();
      this._adapters.set(adapter.name, adapter);
      console.log(`[adapter] ${adapter.displayName}: ${adapter.available ? 'available' : 'not found'}`);
    }
  }

  /** Get adapter by model name (e.g., 'claude', 'gemini', 'codex'). */
  get(name) {
    // Normalize: 'claude', 'sonnet', 'opus', 'haiku' -> claude adapter
    //            'gemini', 'gemini-pro', 'gemini-flash' -> gemini adapter
    //            'codex', 'o3', 'o4-mini', 'gpt-4.1' -> codex adapter
    const normalized = this._normalizeModelName(name);
    return this._adapters.get(normalized) || this._adapters.get(this._defaultAdapter);
  }

  /** Check if a model is available. */
  isAvailable(name) {
    const adapter = this.get(name);
    return adapter ? adapter.available : false;
  }

  /** Return list of available adapters with metadata. */
  listAvailable() {
    const result = [];
    for (const [name, adapter] of this._adapters) {
      if (adapter.available) {
        result.push({ name, displayName: adapter.displayName });
      }
    }
    return result;
  }

  /** Map user-facing model names to adapter names. */
  _normalizeModelName(name) {
    if (!name) return this._defaultAdapter;
    const lower = name.toLowerCase();

    // Claude variants
    if (['claude', 'sonnet', 'opus', 'haiku'].some(v => lower.includes(v))) return 'claude';

    // Gemini variants
    if (lower.includes('gemini') || lower.includes('flash') || lower === 'pro') return 'gemini';

    // Codex / OpenAI variants
    if (['codex', 'o3', 'o4', 'gpt'].some(v => lower.includes(v))) return 'codex';

    return this._defaultAdapter;
  }

  setDefault(name) {
    this._defaultAdapter = this._normalizeModelName(name);
  }
}

module.exports = { AdapterRegistry };
```

### Task 5: Extend task schema with `model` field

**File:** `task-schema.cjs` (modify)

```js
// In validateTask(), add:
if (task.model !== undefined && typeof task.model !== 'string') {
  errors.push('task.model must be a string (e.g., "claude", "gemini", "codex", "sonnet", "gemini-2.5-flash")');
}

// In validatePlan(), add model field validation:
if (plan.model !== undefined && typeof plan.model !== 'string') {
  errors.push('plan.model must be a string');
}
```

**Plan schema extension — add `model` to task definition:**
```json
{
  "tasks": [
    {
      "name": "api",
      "model": "gemini",
      "description": "Build the REST API...",
      ...
    },
    {
      "name": "frontend",
      "model": "claude",
      "description": "Build the React UI...",
      ...
    },
    {
      "name": "tests",
      "model": "codex",
      "description": "Write test suite...",
      ...
    }
  ]
}
```

**Fallback chain:** task.model -> plan.model -> CLI --model flag -> "sonnet" default.

### Task 6: Integrate adapters into TerminalManager

**File:** `terminal-manager.cjs` (modify)

```js
// Extended startSession signature:
startSession(name, workDir, options = {}) {
  const { adapter } = options;  // AgentAdapter instance (optional)
  // ... existing pty spawn logic unchanged ...

  // Store adapter reference on session for output parsing
  session.adapter = adapter || null;
  session.modelName = adapter ? adapter.name : 'claude';

  // ... rest of existing logic ...
}
```

**File:** `server.cjs` (modify)

```js
// When starting a worker task:
async function startWorkerTask(taskName, task, plan) {
  const modelName = task.model || plan.model || state.model || 'sonnet';
  const adapter = adapterRegistry.get(modelName);

  if (!adapter || !adapter.available) {
    throw new Error(`Model "${modelName}" not available. Installed: ${adapterRegistry.listAvailable().map(a => a.name).join(', ')}`);
  }

  // Build model-specific launch command
  const launchCmd = adapter.buildLaunchCommand({
    model: modelName,
    dangerouslySkipPermissions: true,
  });

  // Start pty session
  terminalManager.startSession(taskName, workDir, { adapter });

  // Send the launch command
  terminalManager.sendKeys(taskName, launchCmd);

  // Wait briefly, send blank enter
  await sleep(3000);
  terminalManager.sendKeys(taskName, '');

  // Format prompt through adapter and send
  const workerPrompt = buildWorkerPrompt(task, plan.sharedContext, memoryContext);
  const formattedPrompt = adapter.formatPrompt(workerPrompt, task);
  terminalManager.sendKeys(taskName, formattedPrompt);

  await sleep(1000);
  terminalManager.sendKeys(taskName, '');
}
```

### Task 7: Adapter-aware JsonlMonitor

**File:** `jsonl-monitor.cjs` (modify)

Extend to delegate output parsing to the appropriate adapter:

```js
// In registerSession(), accept adapter:
registerSession(tmuxName, workDir, adapter = null) {
  // ... existing logic ...
  this._sessions.set(tmuxName, {
    // ... existing fields ...
    adapter,  // AgentAdapter instance
    modelName: adapter ? adapter.name : 'claude',
  });

  // If adapter provides different session file location, use it
  if (adapter) {
    const fileInfo = adapter.getSessionFileInfo(workDir);
    info.projectDir = fileInfo.dir;
    // Adjust file pattern matching
    info.filePattern = fileInfo.pattern;
  }
}

// In _processLine(), delegate to adapter:
_processLine(tmuxName, info, line) {
  const adapter = info.adapter;

  if (adapter && adapter.name !== 'claude') {
    // Use adapter's parser for non-Claude models
    const event = adapter.parseOutputLine(line);
    if (!event) return;

    info.lastActivity = Date.now();

    // Extract state
    if (event.state) {
      if (event.state !== info.state) {
        info.state = event.state;
        this.emit('stateChange', tmuxName, event.state, { ...info.tokens });
      }
    }

    // Extract tokens
    if (event.usage) {
      const tokens = adapter.extractTokenUsage(event);
      if (tokens) {
        info.tokens.input += tokens.input;
        info.tokens.output += tokens.output;
        info.tokens.cacheRead += tokens.cacheRead;
        info.tokens.cacheCreation += tokens.cacheCreation;
      }
    }

    // Emit normalized conversation events
    if (event.content) {
      for (const block of event.content) {
        let evt = null;
        if (block.type === 'thinking') {
          evt = { type: 'thinking', content: truncate(block.thinking, 4000), timestamp: Date.now() };
        } else if (block.type === 'text') {
          evt = { type: 'text', content: truncate(block.text, 4000), timestamp: Date.now() };
        } else if (block.type === 'tool_use') {
          evt = { type: 'tool_call', toolName: block.name, toolId: block.id, input: truncateInput(block.input), timestamp: Date.now() };
        } else if (block.type === 'tool_result') {
          evt = { type: 'tool_result', toolId: block.tool_use_id, content: truncate(block.content, 2000), timestamp: Date.now() };
        }
        if (evt) {
          info.conversationBuffer.push(evt);
          if (info.conversationBuffer.length > 200) info.conversationBuffer.shift();
          this.emit('conversation', tmuxName, evt);
        }
      }
    }

    return;
  }

  // Existing Claude-specific parsing (unchanged for backward compat)
  // ... existing _processLine logic ...
}
```

### Task 8: Planning prompt multi-model awareness

**File:** `prompts.cjs` (modify)

Update `buildPlanningPrompt()` to tell the planner about available models:

```js
function buildPlanningPrompt(terminalControlPath, goal, memoryContext, terminalInstruction, modelInstruction, availableModels) {
  const modelSection = availableModels && availableModels.length > 1
    ? `
### Available Models

The following AI models are available for task assignment:
${availableModels.map(m => `- **${m.name}** (${m.displayName})`).join('\n')}

You may assign a \`"model"\` field to each task to specify which model runs it. If omitted, the default model (${modelInstruction}) is used.

**Guidelines for model assignment:**
- Use Claude (sonnet/opus) for complex reasoning, code architecture, and nuanced tasks
- Use Gemini for broad code generation, vision tasks, and large context analysis
- Use Codex for focused code generation, test writing, and code refactoring
- Use the default model if unsure — don't over-optimize model selection
`
    : '';

  return `...existing planning prompt...
${modelSection}
## Goal

${goal}
...`;
}
```

**Add `model` field to the plan JSON schema documentation in the prompt:**
```json
{
  "tasks": [
    {
      "name": "<terminal-name>",
      "model": "<optional: 'claude', 'gemini', 'codex', or specific variant like 'sonnet', 'gemini-2.5-flash'>",
      ...
    }
  ]
}
```

### Task 9: Dashboard model badges + model selector

**File:** `public/src/components/TopologyGraph.js` (modify)

**Model badge on graph nodes:**
```js
// In node rendering (SVG or Canvas):
// Add model icon/badge below the agent name

// SVG version:
const modelBadge = html`
  <text x=${node.x + 8} y=${node.y + node.height - 8}
        class="model-badge model-${node.modelName || 'claude'}"
        font-size="10" fill=${getModelColor(node.modelName)}>
    ${getModelLabel(node.modelName)}
  </text>
`;

function getModelLabel(model) {
  if (!model || model === 'claude') return 'C';  // Claude
  if (model === 'gemini') return 'G';             // Gemini
  if (model === 'codex') return 'X';              // Codex
  return '?';
}

function getModelColor(model) {
  if (!model || model === 'claude') return '#ff9f1c';  // Claude orange
  if (model === 'gemini') return '#4285F4';            // Google blue
  if (model === 'codex') return '#10a37f';             // OpenAI green
  return '#8888a8';
}
```

**File:** `public/src/components/AgentDetail.js` (modify)

Add model info to agent detail header:
```js
// In agent header section:
html`<span class="agent-model-badge" style="color: ${getModelColor(agent.modelName)}">
  ${agent.modelName || 'claude'}
</span>`
```

**File:** `public/src/components/CommandBar.js` (modify)

Add model selector dropdown that shows available models:
```js
// Fetch available models from server
const [availableModels, setAvailableModels] = useState([]);
useEffect(async () => {
  const res = await fetch('/api/models');
  setAvailableModels(await res.json());
}, []);
```

### Task 10: Model-aware cost tracking + analytics

**File:** `database.cjs` (modify)

Add `model` column to tasks table:
```sql
ALTER TABLE tasks ADD COLUMN model TEXT;
```

**File:** `server.cjs` — analytics endpoint modification:

```js
// GET /api/models — list available models
app.get('/api/models', (req, res) => {
  res.json(adapterRegistry.listAvailable());
});

// GET /api/analytics — add model breakdown
// In HistoryDB.getAnalytics():
modelBreakdown() {
  return this.db.prepare(`
    SELECT model, COUNT(*) as task_count,
           SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
    FROM tasks
    WHERE model IS NOT NULL
    GROUP BY model
  `).all();
}
```

### Task 11: Cross-model retry fallback

**File:** `task-schema.cjs` (modify)

Add `fallbackModel` field to task schema:
```js
// In validateTask():
if (task.fallbackModel !== undefined && typeof task.fallbackModel !== 'string') {
  errors.push('task.fallbackModel must be a string');
}
```

**File:** `conductor.cjs` (modify)

In retry logic, check for fallbackModel:
```js
async _scheduleRetry(taskName) {
  const task = this.plan.tasks.find(t => t.name === taskName);
  const ts = this.taskStatus[taskName];

  // If all retries exhausted with primary model and fallbackModel specified, try fallback
  if (!canRetryTask(ts) && task.fallbackModel) {
    const fallbackAdapter = this.adapterRegistry.get(task.fallbackModel);
    if (fallbackAdapter && fallbackAdapter.available) {
      console.log(`[conductor] Task ${taskName}: primary model exhausted, falling back to ${task.fallbackModel}`);
      ts.attempts = 0; // reset attempts for fallback
      ts.maxAttempts = 1; // one shot with fallback
      ts.currentModel = task.fallbackModel;
      ts.status = TASK_STATES.RETRYING;
      this.emit('taskRetryWithFallback', taskName, task.fallbackModel);
      return;
    }
  }

  // ... existing retry logic ...
}
```

**Plan schema example with fallback:**
```json
{
  "tasks": [
    {
      "name": "complex-reasoning",
      "model": "codex",
      "fallbackModel": "claude",
      "retryCount": 1,
      "description": "Try with Codex first, fall back to Claude if it fails"
    }
  ]
}
```

---

## Milestone 2: xterm.js Terminal Emulator

**Goal:** Embed a real terminal in the Agent Detail Panel, replacing the JSONL tail view with full interactive terminal access.

### Task 12: Add xterm.js + WebSocket terminal protocol

**Files:** `public/src/components/Terminal.js` (new, ~150 lines), `public/lib/xterm/` (vendored)

**Vendor xterm.js:**
```bash
# Download xterm.js ESM bundle + CSS
# Files: xterm.js (~100KB), xterm.css (~15KB), xterm-addon-fit.js (~5KB)
```

**Terminal component:**
```js
import { Terminal } from '../../lib/xterm/xterm.js';
import { FitAddon } from '../../lib/xterm/xterm-addon-fit.js';

function AgentTerminal({ agentName }) {
  const termRef = useRef(null);
  const containerRef = useRef(null);

  useEffect(() => {
    const term = new Terminal({
      theme: {
        background: '#0a0a12',
        foreground: '#e8e8f0',
        cursor: '#00ff88',
      },
      fontSize: 12,
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(containerRef.current);
    fitAddon.fit();

    const ws = new WebSocket(`ws://${location.host}/ws/terminal/${agentName}`);
    ws.binaryType = 'arraybuffer';

    ws.onmessage = (event) => {
      term.write(new Uint8Array(event.data));
    };

    term.onData((data) => {
      ws.send(data);
    });

    const resizeObserver = new ResizeObserver(() => fitAddon.fit());
    resizeObserver.observe(containerRef.current);

    termRef.current = term;
    return () => {
      resizeObserver.disconnect();
      ws.close();
      term.dispose();
    };
  }, [agentName]);

  return html`<div ref=${containerRef} class="agent-terminal" style="height: 100%; width: 100%;" />`;
}
```

### Task 13: WebSocket terminal routing on server

**File:** `ws-server.cjs` (modify)

Add `/ws/terminal/:name` for per-agent terminal streams:

```js
httpServer.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const match = url.pathname.match(/^\/ws\/terminal\/(.+)$/);

  if (match) {
    const agentName = match[1];
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this._attachTerminal(ws, agentName);
    });
  } else if (url.pathname === '/ws') {
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      this._onConnect(ws);
    });
  } else {
    socket.destroy();
  }
});

_attachTerminal(ws, agentName) {
  const session = this.terminalManager.getSession(agentName);
  if (!session) {
    ws.close(4004, 'Agent not found');
    return;
  }

  const history = this.terminalManager.readOutput(agentName, 200);
  if (history) ws.send(Buffer.from(history));

  const onData = (name, data) => {
    if (name === agentName && ws.readyState === WebSocket.OPEN) {
      ws.send(data);
    }
  };
  this.terminalManager.on('output', onData);

  ws.on('message', (raw) => {
    if (typeof raw === 'string') {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === 'resize') {
          this.terminalManager.resize(agentName, msg.cols, msg.rows);
          return;
        }
      } catch (_) {}
    }
    this.terminalManager.sendKeys(agentName, raw.toString());
  });

  ws.on('close', () => {
    this.terminalManager.removeListener('output', onData);
  });
}
```

### Task 14: Terminal tab in AgentDetail + resize protocol

**File:** `public/src/components/AgentDetail.js` (modify)

Add a 4th tab: **Terminal** (alongside Conversation, Files, Telemetry).

```js
const TABS = [
  { id: 'conversation', label: 'Conversation' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'files', label: 'Files' },
  { id: 'telemetry', label: 'Telemetry' },
];
```

- Terminal tab lazy-loads (WebSocket connects on first tab switch)
- Show "Agent not running" if agent has no active pty session
- xterm.css loaded via `<link>` in index.html
- Resize: FitAddon sends resize events over WebSocket

**TerminalManager.resize() addition:**
```js
resize(name, cols, rows) {
  const session = this._sessions.get(name);
  if (session && session.alive && session.pty) {
    session.pty.resize(cols, rows);
  }
}
```

---

## Milestone 3: elkjs Graph Layout

**Goal:** Replace manual topological layout with elkjs Sugiyama algorithm for DAGs with 10+ nodes.

### Task 15: Add elkjs dependency + layout wrapper

**File:** `package.json` (modify) + `public/src/graph/elk-layout.js` (new, ~120 lines)

```js
import ELK from '../../lib/elkjs/elk.bundled.js';

const elk = new ELK();

export async function computeElkLayout(nodes, edges, options = {}) {
  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.layered.spacing.nodeNodeBetweenLayers': '80',
      'elk.layered.spacing.edgeNodeBetweenLayers': '30',
      'elk.spacing.nodeNode': '40',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      ...options,
    },
    children: nodes.map(n => ({
      id: n.id,
      width: n.width || 180,
      height: n.height || 90,
      labels: [{ text: n.label }],
    })),
    edges: edges.map((e, i) => ({
      id: `e${i}`,
      sources: [e.from],
      targets: [e.to],
    })),
  };

  const result = await elk.layout(graph);

  return {
    nodes: result.children.map(c => ({ id: c.id, x: c.x, y: c.y, width: c.width, height: c.height })),
    edges: result.edges.map(e => ({ from: e.sources[0], to: e.targets[0], sections: e.sections })),
    width: result.width,
    height: result.height,
  };
}
```

### Task 16: Integrate ELK into TopologyGraph + layout commands

**File:** `public/src/components/TopologyGraph.js` (modify)

```js
const ELK_THRESHOLD = 10;

useEffect(async () => {
  if (nodes.length >= ELK_THRESHOLD) {
    const layout = await computeElkLayout(
      nodes.map(n => ({ id: n.name, label: n.name, width: 180, height: 90 })),
      edges.map(e => ({ from: e.from, to: e.to }))
    );
    setPositions(layout);
  } else {
    setPositions(manualLayout(nodes, edges));
  }
}, [nodes, edges]);
```

**CommandPalette additions:**
- "Graph Layout: Auto" (default)
- "Graph Layout: Force ELK"
- "Graph Layout: Left-to-Right" / "Top-to-Bottom"

---

## Milestone 4: Compare Mode

**Goal:** Side-by-side comparison of two historical runs.

### Task 17: Compare endpoint + verdict generation

**File:** `database.cjs` (modify)

```js
compareRuns(idA, idB) {
  const runA = this.getRun(idA);
  const runB = this.getRun(idB);
  if (!runA || !runB) return null;

  return {
    runs: [runA, runB],
    comparison: {
      duration: { a: runA.duration, b: runB.duration, diff: runB.duration - runA.duration },
      cost: { a: runA.estimated_cost, b: runB.estimated_cost, diff: runB.estimated_cost - runA.estimated_cost },
      tokens: {
        input: { a: runA.total_input_tokens, b: runB.total_input_tokens },
        output: { a: runA.total_output_tokens, b: runB.total_output_tokens },
      },
      taskCounts: {
        a: { total: runA.tasks.length, completed: runA.tasks.filter(t => t.status === 'completed').length, failed: runA.tasks.filter(t => t.status === 'failed').length },
        b: { total: runB.tasks.length, completed: runB.tasks.filter(t => t.status === 'completed').length, failed: runB.tasks.filter(t => t.status === 'failed').length },
      },
      models: {
        a: [...new Set(runA.tasks.map(t => t.model).filter(Boolean))],
        b: [...new Set(runB.tasks.map(t => t.model).filter(Boolean))],
      },
    },
    verdict: generateVerdict(runA, runB),
  };
}
```

**Endpoint:** `GET /api/history/compare/:a/:b`

**Verdict generation** includes model comparison when different models were used.

### Task 18: CompareView component + selection in HistoryView

**File:** `public/src/components/CompareView.js` (new, ~200 lines)

Layout with metrics table, diff percentages (color-coded), task timeline bars, model badges per run, and auto-generated verdict.

**File:** `public/src/components/HistoryView.js` (modify)

Multi-select with checkboxes. "Compare Selected" button when exactly 2 selected.

---

## Milestone 5: Replay Mode

**Goal:** Replay a past run's event stream with a timeline scrubber.

### Task 19: Event stream persistence

**File:** `database.cjs` (modify)

```sql
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  timestamp INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  agent_name TEXT,
  data_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_run_id ON events(run_id);
CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(run_id, timestamp);
```

Capture events during workflow via `broadcastAndSave()` wrapper.

### Task 20: Replay endpoint + ReplayView component

**Endpoint:** `GET /api/history/:id/events?from=0`

**File:** `public/src/components/ReplayView.js` (new, ~250 lines)

Full-screen overlay with topology graph, playback controls (play/pause, step, speed 1x/2x/4x/10x), timeline scrubber. State reconstructed by replaying events up to playhead. Model badges visible on replay nodes.

### Task 21: Replay integration

HistoryView "Replay" button + CommandPalette "Replay Last Run" command.

---

## Milestone 6: Plugin/Extension System

**Goal:** Third-party extensions hook into lifecycle events, add custom panels, register agent runtimes.

### Task 22: Plugin loader + registry

**File:** `plugin-manager.cjs` (new, ~200 lines)

PluginManager loads plugins from `plugins/` directory. Each plugin has `manifest.json` + `index.js`. Plugin API: `onHook()`, `registerPanel()`, `registerRuntime()`, `log()`.

Plugins can register new AgentAdapter implementations via `registerRuntime()`, enabling community-contributed model adapters beyond Claude/Gemini/Codex.

### Task 23: Lifecycle hooks integration

**File:** `server.cjs` (modify)

Wire hooks: `workflow:start`, `workflow:end`, `task:start`, `task:complete`, `task:fail`, `task:retry`, `agent:stateChange`, `intervention:pause`, `intervention:inject`.

### Task 24: Plugin manifest spec + example plugin

**File:** `docs/plugin-spec.md` (new)

Document plugin directory structure, manifest format, hook list, panel registration.

**Example: Slack notifications plugin + custom model adapter plugin.**

### Task 25: Plugin panels in dashboard

**File:** `public/src/components/PluginPanel.js` (new)

Dynamic `import()` of plugin panel JS. Panels rendered in sidebar/bottom tabs.

---

## Milestone 7: Agent Branching/Forking

**Goal:** Duplicate a running agent's state and try an alternative prompt. Both branches run concurrently.

### Task 26: Branch API endpoint

**File:** `server.cjs` (modify)

`POST /api/agent/:name/branch` — creates worktree copy, spawns new pty, sends modified prompt. Tracks branch relationships in state. Optionally run branch with a different model than the original.

```json
{
  "newPrompt": "Try a different approach: use Redis instead of SQLite",
  "branchName": "worker-1-alt",
  "model": "gemini"
}
```

### Task 27: Branch visualization in graph

Branch nodes shown with dashed borders, branch edges labeled with prompt preview. Model badge reflects branch model (may differ from original).

### Task 28: Branch management UI + keyboard shortcuts

AgentDetail "Branch" section: list branches, "Pick Winner", "Kill Branch", "Merge Branch" buttons. `B` key opens branch dialog. CommandPalette: "Branch Agent", "List Branches", "Pick Winner".

---

## Milestone 8: Integration & Polish

### Task 29: End-to-end integration testing

Verify complete flows:
- **Multi-model:** Plan with mixed models -> each task launches correct CLI -> output parsed correctly -> cost tracked per model
- **Fallback:** Task fails with primary model -> retries with fallback model -> succeeds
- **Terminal:** xterm.js connects -> interactive session works -> resize handles correctly
- **ELK:** 15+ node plan -> clean layout -> pan/zoom works
- **Compare:** 2 runs with different models -> comparison shows model breakdown
- **Replay:** Replay shows model badges on replayed nodes
- **Plugins:** Sample plugin loads -> hooks fire -> panel renders
- **Branching:** Branch with different model -> both run concurrently -> pick winner

### Task 30: Performance audit

- Multi-model: verify adapter detection adds <100ms to startup
- Cost tracking: verify per-model rates produce accurate estimates
- xterm.js: no memory leak on repeated open/close
- ELK: <500ms layout for 50-node graphs
- Replay: smooth playback with 1000+ events at 10x

### Task 31: Documentation

- Multi-model setup guide (installing Gemini CLI, Codex CLI)
- Plan schema reference with `model` and `fallbackModel` fields
- Model comparison guide (strengths, costs, when to use each)
- Plugin development guide
- Branch/fork workflow guide
- Keyboard shortcut reference update

---

## Dependency Graph

```
Milestone 1 (Multi-Model) — FOUNDATION, blocks M2-M7 integration:
  Task 1 (AgentAdapter + Claude) ── Task 4 (Registry)
  Task 2 (Gemini adapter) ── Task 4 (Registry)
  Task 3 (Codex adapter) ── Task 4 (Registry)
  Task 4 (Registry) ── Task 6 (TerminalManager integration)
  Task 5 (schema extension) ── Task 6
  Task 6 ── Task 7 (JsonlMonitor adapter-aware)
  Task 6 ── Task 8 (Planning prompt update)
  Task 7 ── Task 9 (Dashboard model badges)
  Task 4 ── Task 10 (Cost tracking)
  Task 6 ── Task 11 (Cross-model fallback)

Milestone 2 (Terminal):
  Task 12 (xterm.js component) ──┐
  Task 13 (WebSocket routing) ───┴── Task 14 (Terminal tab + resize)

Milestone 3 (ELK Layout):
  Task 15 (elkjs + wrapper) ── Task 16 (TopologyGraph integration + commands)

Milestone 4 (Compare):
  Task 17 (endpoint + verdict) ── Task 18 (CompareView + selection)

Milestone 5 (Replay):
  Task 19 (event persistence) ── Task 20 (ReplayView) ── Task 21 (integration)

Milestone 6 (Plugins):
  Task 22 (plugin loader) ── Task 23 (hooks) ── Task 25 (panels)
  Task 22 ── Task 24 (spec + examples)

Milestone 7 (Branching):
  Task 26 (branch API) ── Task 27 (graph viz) ── Task 28 (UI + shortcuts)

Milestone 8 (Polish):
  Task 29 (integration tests) — depends on M1-M7
  Task 30 (performance) — depends on M1-M7
  Task 31 (docs) — can start early, finalized after M1-M7
```

## Parallelization Opportunities

| Group | Tasks | Dependencies |
|-------|-------|-------------|
| Multi-Model Core (M1) | 1, 2, 3, 4, 5 | Tasks 1-3 parallel, then 4+5 |
| Multi-Model Integration (M1) | 6, 7, 8, 9, 10, 11 | Sequential after core, but 9+10+11 can parallel after 7 |
| Terminal (M2) | 12, 13, 14 | 12+13 parallel, then 14. Independent of M1 |
| ELK Layout (M3) | 15, 16 | Sequential. Independent of M1 |
| Compare (M4) | 17, 18 | Sequential. Independent of M1 |
| Replay (M5) | 19, 20, 21 | Sequential. Independent of M1 |
| Plugins (M6) | 22, 23, 24, 25 | 22 first, then 23+24 parallel, then 25 |
| Branching (M7) | 26, 27, 28 | Sequential |
| Polish (M8) | 29, 30, 31 | 29+30 depend on all, 31 independent |

**Max parallelism:** M1 core (tasks 1-3) + M2 + M3 + M4 + M5 can all start simultaneously (7 independent streams). M6 and M7 are also independent of M1 structurally but benefit from M1 completing for model-aware features.

**Suggested execution order for single developer:**
1. Tasks 1-5 (adapter core + schema) — foundational, unblocks everything
2. Tasks 6-8 (integration) + Tasks 12-13 (terminal core) + Task 15 (elkjs) in parallel
3. Tasks 9-11 (dashboard + cost + fallback) + Task 14 (terminal tab) + Task 16 (ELK integration)
4. Tasks 17-21 (compare + replay) + Tasks 22-24 (plugin core)
5. Tasks 25-28 (plugin panels + branching)
6. Tasks 29-31 (polish)

**Suggested execution order for multi-agent team (5 agents):**

| Agent | Stream |
|-------|--------|
| Agent 1 | M1 (Multi-Model): Tasks 1-11 |
| Agent 2 | M2 (Terminal): Tasks 12-14 |
| Agent 3 | M3 (ELK) + M4 (Compare): Tasks 15-18 |
| Agent 4 | M5 (Replay) + M6 (Plugins): Tasks 19-25 |
| Agent 5 | M7 (Branching): Tasks 26-28 |
| All | M8 (Polish): Tasks 29-31 |

## Risk Mitigation

| Risk | Mitigation |
|------|-----------|
| Gemini CLI output format changes between versions | Adapter pattern isolates changes. GeminiAdapter.parseOutputLine() is the single point to update |
| Codex CLI has no structured output mode | Fall back to heuristic text parsing. Pattern matching for common Codex output patterns. Terminal output still viewable via xterm.js |
| Gemini/Codex session file locations differ from Claude | Each adapter's getSessionFileInfo() returns the correct path. JsonlMonitor delegates file discovery to adapter |
| Model-specific prompt incompatibilities | formatPrompt() per adapter allows model-specific adjustments. Start with passthrough, refine based on testing |
| Rate limits differ across providers | Adapter can expose rate limit info. ConductorExecutor can stagger launches per provider. MAX_CONCURRENT_AGENTS already exists from Phase 4 |
| Cost rates change frequently | getCostRates() in each adapter uses hardcoded defaults but can be overridden via config. Update rates in adapter file as needed |
| Cross-model fallback creates confusing state | Clear UI indication: "Retrying with [model]" badge. History tracks which model actually ran each task |
| xterm.js bundle size (~100KB) | Lazy-load: only download when Terminal tab opened |
| xterm.js + node-pty encoding mismatches | Use `binaryType: 'arraybuffer'` on WebSocket |
| elkjs layout slow for large graphs | Cache results, only recompute on node/edge changes |
| Replay memory with many events | Paginate (500 at a time), reconstruct only task/agent states |
| Plugin security | Plugins run in same process (trusted). Document access level |
| Branch resource exhaustion | Limit max 3 branches per agent. Warn at system pty limit |
| Event persistence bloating SQLite | Cap 10,000 events per run. Configurable retention |

## Commit Plan

```
feat(phase5): AgentAdapter interface + ClaudeAdapter
feat(phase5): GeminiAdapter for Gemini CLI integration
feat(phase5): CodexAdapter for OpenAI Codex CLI integration
feat(phase5): AdapterRegistry with auto-detection
feat(phase5): extend task schema with model + fallbackModel fields
feat(phase5): integrate adapters into TerminalManager session launch
feat(phase5): adapter-aware JsonlMonitor output parsing
feat(phase5): multi-model planning prompt + available models endpoint
feat(phase5): dashboard model badges on graph nodes + agent detail
feat(phase5): per-model cost tracking + analytics breakdown
feat(phase5): cross-model retry fallback in ConductorExecutor
feat(phase5): vendor xterm.js + fit addon
feat(phase5): AgentTerminal component + WebSocket terminal routing
feat(phase5): terminal tab in AgentDetail + resize protocol
feat(phase5): elkjs dependency + ELK layout wrapper
feat(phase5): integrate ELK layout into TopologyGraph + layout commands
feat(phase5): compare endpoint + verdict generation (model-aware)
feat(phase5): CompareView component + compare selection in HistoryView
feat(phase5): event stream persistence (SQLite events table)
feat(phase5): ReplayView component with timeline scrubber
feat(phase5): replay integration (HistoryView + CommandPalette)
feat(phase5): plugin manager + loader (plugin-manager.cjs)
feat(phase5): lifecycle hooks integration in server.cjs
feat(phase5): plugin manifest spec + example plugins (slack, custom model adapter)
feat(phase5): plugin panels in dashboard
feat(phase5): agent branch API endpoint (model-aware)
feat(phase5): branch visualization in topology graph
feat(phase5): branch management UI + keyboard shortcuts
feat(phase5): end-to-end integration testing (multi-model + all features)
feat(phase5): performance audit + optimization
docs(phase5): multi-model setup guide, plugin spec, branching guide, feature docs
```
