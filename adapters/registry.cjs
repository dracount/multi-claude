#!/usr/bin/env node
"use strict";

const { ClaudeAdapter } = require("./claude-adapter.cjs");
const { GeminiAdapter } = require("./gemini-adapter.cjs");
const { CodexAdapter } = require("./codex-adapter.cjs");

/**
 * AdapterRegistry — discovers and manages all model CLI adapters.
 * Called once at server startup to detect available CLIs.
 */
class AdapterRegistry {
  constructor() {
    this._adapters = new Map();
    this._defaultAdapter = "claude";
  }

  /**
   * Detect all available model CLIs and register their adapters.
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
      console.log(`[adapter] ${adapter.displayName}: ${adapter.available ? "available" : "not found"}`);
    }
  }

  /** Get adapter by model name (e.g., 'claude', 'gemini', 'codex', 'sonnet'). */
  get(name) {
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
    if (["claude", "sonnet", "opus", "haiku"].some(v => lower.includes(v))) return "claude";

    // Gemini variants
    if (lower.includes("gemini")) return "gemini";

    // Codex / OpenAI variants
    if (["codex", "o3", "o4", "gpt"].some(v => lower.includes(v))) return "codex";

    return this._defaultAdapter;
  }

  setDefault(name) {
    this._defaultAdapter = this._normalizeModelName(name);
  }
}

module.exports = { AdapterRegistry };
