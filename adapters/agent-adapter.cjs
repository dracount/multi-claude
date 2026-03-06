#!/usr/bin/env node
"use strict";

/**
 * AgentAdapter — abstract interface for AI model CLI integrations.
 * Each adapter knows how to launch, prompt, and parse output for one model.
 */
class AgentAdapter {
  constructor() {
    this.name = "unknown";
    this.displayName = "Unknown";
    this.available = false;
    this.cliPath = null;
  }

  /** Validate a model name to prevent shell injection. */
  _validateModelName(model) {
    if (!model || typeof model !== "string") return;
    if (!/^[a-zA-Z0-9._-]+$/.test(model)) {
      throw new Error(`Invalid model name: ${model}`);
    }
  }

  /** Check if the CLI is installed and accessible. Sets this.available. */
  async detect() { throw new Error("Not implemented"); }

  /**
   * Build the shell command to launch this model in a pty session.
   * @param {Object} opts - { model, dangerouslySkipPermissions }
   * @returns {string} shell command to execute
   */
  buildLaunchCommand(opts) { throw new Error("Not implemented"); }

  /**
   * Build the shell command to resume a crashed session.
   * @param {string} sessionId
   * @returns {string} shell command
   */
  buildResumeCommand(sessionId) { throw new Error("Not implemented"); }

  /**
   * Format a task prompt for this model's expected input style.
   * @param {string} rawPrompt - the generic worker prompt
   * @param {Object} task - the task definition
   * @returns {string} model-specific prompt
   */
  formatPrompt(rawPrompt, task) { return rawPrompt; }

  /**
   * Parse a line of output from this model's session file.
   * Returns normalized event or null if unparseable.
   * @param {string} line - raw output line
   * @returns {Object|null}
   */
  parseOutputLine(line) { throw new Error("Not implemented"); }

  /**
   * Get the session file search pattern for this model.
   * @param {string} workDir
   * @returns {{ dir: string, pattern: string, format: string }}
   */
  getSessionFileInfo(workDir) { throw new Error("Not implemented"); }

  /**
   * Extract token usage from a parsed message.
   * @param {Object} msg - parsed message object
   * @returns {{ input: number, output: number, cacheRead: number, cacheCreation: number } | null}
   */
  extractTokenUsage(msg) { return null; }

  /**
   * Get cost per token for this model variant.
   * @param {string} modelVariant
   * @returns {{ inputPer1k: number, outputPer1k: number }}
   */
  getCostRates(modelVariant) { return { inputPer1k: 0, outputPer1k: 0 }; }
}

module.exports = { AgentAdapter };
