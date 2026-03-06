#!/usr/bin/env node
"use strict";

const { execFileSync } = require("child_process");
const path = require("path");
const os = require("os");
const { AgentAdapter } = require("./agent-adapter.cjs");

/**
 * CodexAdapter — adapter for the OpenAI Codex CLI.
 * Supports --full-auto and --dangerously-bypass-approvals-and-sandbox modes.
 */
class CodexAdapter extends AgentAdapter {
  constructor() {
    super();
    this.name = "codex";
    this.displayName = "Codex";
  }

  async detect() {
    try {
      execFileSync("which", ["codex"], { encoding: "utf-8", timeout: 5000, stdio: "pipe" });
      this.cliPath = "codex";
      this.available = true;
    } catch (_) {
      this.available = false;
    }
    return this.available;
  }

  buildLaunchCommand({ model = "o4-mini", dangerouslySkipPermissions = true } = {}) {
    this._validateModelName(model);
    const approvalFlag = dangerouslySkipPermissions
      ? "--dangerously-bypass-approvals-and-sandbox"
      : "--full-auto";
    return `codex ${approvalFlag} --model ${model}`;
  }

  buildResumeCommand(sessionId) {
    return `codex resume --last --dangerously-bypass-approvals-and-sandbox`;
  }

  formatPrompt(rawPrompt, task) {
    return rawPrompt;
  }

  parseOutputLine(line) {
    try {
      const msg = JSON.parse(line);
      return this._normalizeCodexMessage(msg);
    } catch (_) {
      if (line.includes("Thinking...") || line.includes("Planning...")) {
        return { type: "assistant", state: "active", content: [{ type: "thinking", thinking: line }] };
      }
      if (line.includes("Running:") || line.includes("Executing:")) {
        return { type: "assistant", state: "tool_use", content: [{ type: "tool_use", name: "bash", input: { command: line } }] };
      }
      if (line.trim()) {
        return { type: "text", content: line, state: "active" };
      }
      return null;
    }
  }

  _normalizeCodexMessage(msg) {
    return {
      type: msg.type || "unknown",
      state: msg.type === "function_call" ? "tool_use" : "active",
      content: msg.content ? [{ type: "text", text: msg.content }] : [],
      usage: msg.usage || {},
      raw: msg,
    };
  }

  getSessionFileInfo(workDir) {
    return {
      dir: path.join(os.homedir(), ".codex", "sessions"),
      pattern: "*.jsonl",
      format: "codex-jsonl",
    };
  }

  extractTokenUsage(msg) {
    const usage = msg.usage || {};
    return {
      input: usage.prompt_tokens || usage.input_tokens || 0,
      output: usage.completion_tokens || usage.output_tokens || 0,
      cacheRead: (usage.prompt_tokens_details && usage.prompt_tokens_details.cached_tokens) || 0,
      cacheCreation: 0,
    };
  }

  getCostRates(modelVariant) {
    const rates = {
      o3: { inputPer1k: 0.01, outputPer1k: 0.04 },
      "o4-mini": { inputPer1k: 0.0011, outputPer1k: 0.0044 },
      "gpt-4.1": { inputPer1k: 0.002, outputPer1k: 0.008 },
    };
    return rates[modelVariant] || rates["o4-mini"];
  }
}

module.exports = { CodexAdapter };
