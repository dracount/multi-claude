#!/usr/bin/env node
"use strict";

const { execFileSync } = require("child_process");
const path = require("path");
const os = require("os");
const { AgentAdapter } = require("./agent-adapter.cjs");

/**
 * ClaudeAdapter — adapter for the Claude Code CLI.
 * Extracts existing Claude-specific logic from server/monitor into a reusable adapter.
 */
class ClaudeAdapter extends AgentAdapter {
  constructor() {
    super();
    this.name = "claude";
    this.displayName = "Claude";
  }

  async detect() {
    try {
      execFileSync("which", ["claude"], { encoding: "utf-8", timeout: 5000, stdio: "pipe" });
      this.cliPath = "claude";
      this.available = true;
    } catch (_) {
      this.available = false;
    }
    return this.available;
  }

  buildLaunchCommand({ model = "sonnet", dangerouslySkipPermissions = true } = {}) {
    this._validateModelName(model);
    const flags = dangerouslySkipPermissions ? "--dangerously-skip-permissions" : "";
    return `claude ${flags} --model ${model}`.trim();
  }

  buildResumeCommand(sessionId) {
    return `claude --resume "${sessionId}" --dangerously-skip-permissions`;
  }

  formatPrompt(rawPrompt, task) {
    return rawPrompt;
  }

  parseOutputLine(line) {
    try {
      const msg = JSON.parse(line);
      return this._normalizeMessage(msg);
    } catch (_) {
      return null;
    }
  }

  _normalizeMessage(msg) {
    if (msg.type === "assistant" && msg.message) {
      const stopReason = msg.message.stop_reason;
      let state = "active";
      if (stopReason === "tool_use") state = "tool_use";
      else if (stopReason) state = "idle";

      return {
        type: "assistant",
        state,
        usage: msg.message.usage || {},
        content: msg.message.content || [],
        raw: msg,
      };
    }
    if (msg.type === "system" && msg.subtype === "turn_duration") {
      return {
        type: "turn_complete",
        durationMs: msg.duration_ms || (msg.duration_seconds ? msg.duration_seconds * 1000 : 0),
      };
    }
    return { type: msg.type, raw: msg };
  }

  getSessionFileInfo(workDir) {
    const absDir = path.resolve(workDir);
    const encoded = absDir.replace(/[/\\]/g, "-");
    return {
      dir: path.join(os.homedir(), ".claude", "projects", encoded),
      pattern: "*.jsonl",
      format: "jsonl",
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
      sonnet: { inputPer1k: 0.003, outputPer1k: 0.015 },
      opus: { inputPer1k: 0.015, outputPer1k: 0.075 },
      haiku: { inputPer1k: 0.00025, outputPer1k: 0.00125 },
    };
    return rates[modelVariant] || rates.sonnet;
  }
}

module.exports = { ClaudeAdapter };
