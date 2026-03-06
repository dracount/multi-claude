#!/usr/bin/env node
"use strict";

const { execFileSync } = require("child_process");
const path = require("path");
const os = require("os");
const { AgentAdapter } = require("./agent-adapter.cjs");

/**
 * GeminiAdapter — adapter for the Gemini CLI.
 * Supports --yolo mode, -o stream-json for structured output, and --resume.
 */
class GeminiAdapter extends AgentAdapter {
  constructor() {
    super();
    this.name = "gemini";
    this.displayName = "Gemini";
    // Preference order: best first, flash as reliable fallback
    this.modelFallbackChain = [
      "gemini-3.1-pro-preview",
      "gemini-3-pro-preview",
      "gemini-3-flash-preview",
    ];
    this.defaultModel = this.modelFallbackChain[0];
  }

  async detect() {
    try {
      execFileSync("which", ["gemini"], { encoding: "utf-8", timeout: 5000, stdio: "pipe" });
      this.cliPath = "gemini";
      this.available = true;
    } catch (_) {
      this.available = false;
      return this.available;
    }

    // Probe best model — capacity issues get retried, rate limits fall through
    for (const model of this.modelFallbackChain) {
      const result = await this._probeModel(model);
      if (result === "ok") {
        this.defaultModel = model;
        console.log(`[adapter] Gemini: using ${model}`);
        return this.available;
      } else if (result === "rate_limited") {
        console.log(`[adapter] Gemini: ${model} rate-limited, trying next model`);
        continue; // fall through to next model
      } else {
        // Unknown error — try next
        console.log(`[adapter] Gemini: ${model} failed (${result}), trying next model`);
        continue;
      }
    }
    // All probes failed — still available, default to best and hope for the best
    this.defaultModel = this.modelFallbackChain[0];
    console.log(`[adapter] Gemini: all probes failed, defaulting to ${this.defaultModel}`);
    return this.available;
  }

  /**
   * Probe a model with retries for capacity issues.
   * @returns {"ok"|"rate_limited"|"error"}
   */
  async _probeModel(model) {
    const delays = [2000, 4000, 8000, 15000, 30000]; // 2s, 4s, 8s, 15s, 30s
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        execFileSync("gemini", ["--model", model, "-p", "ok"], {
          encoding: "utf-8", timeout: 30000, stdio: "pipe",
        });
        return "ok";
      } catch (e) {
        const msg = (e.stderr || e.message || "").toString();
        if (msg.includes("429") || msg.toLowerCase().includes("rate limit") || msg.toLowerCase().includes("quota")) {
          return "rate_limited"; // don't retry, fall to next model
        }
        if (msg.includes("503") || msg.includes("overloaded") || msg.toLowerCase().includes("capacity")) {
          if (attempt >= delays.length) return "error"; // exhausted retries
          const delay = delays[attempt];
          console.log(`[adapter] Gemini: ${model} capacity issue (attempt ${attempt + 1}/${delays.length}), retrying in ${delay / 1000}s`);
          await new Promise(r => setTimeout(r, delay));
          continue;
        }
        return "error";
      }
    }
    return "error";
  }

  /**
   * Get the next fallback model after a rate limit (429).
   * For capacity issues (503), retry the SAME model — don't call this.
   * Returns null if no more fallbacks.
   */
  getNextFallback(currentModel) {
    const idx = this.modelFallbackChain.indexOf(currentModel);
    if (idx === -1 || idx >= this.modelFallbackChain.length - 1) return null;
    return this.modelFallbackChain[idx + 1];
  }

  /**
   * Classify an error as rate_limit, capacity, or other.
   * Use this at runtime to decide: retry same model (capacity) or fallback (rate_limit).
   */
  classifyError(errorMsg) {
    const msg = (errorMsg || "").toLowerCase();
    if (msg.includes("429") || msg.includes("rate limit") || msg.includes("quota")) {
      return "rate_limit";
    }
    if (msg.includes("503") || msg.includes("overloaded") || msg.includes("capacity") || msg.includes("unavailable")) {
      return "capacity";
    }
    return "other";
  }

  buildLaunchCommand({ model, dangerouslySkipPermissions = true } = {}) {
    const resolvedModel = model || this.defaultModel || "gemini-3.1-pro-preview";
    this._validateModelName(resolvedModel);
    const approvalFlag = dangerouslySkipPermissions ? "--yolo" : "";
    return `gemini ${approvalFlag} -m ${resolvedModel}`.trim();
  }

  buildResumeCommand(sessionId) {
    return `gemini --resume "${sessionId}" --yolo`;
  }

  formatPrompt(rawPrompt, task) {
    return rawPrompt;
  }

  parseOutputLine(line) {
    try {
      const msg = JSON.parse(line);
      return this._normalizeGeminiMessage(msg);
    } catch (_) {
      if (line.trim()) {
        return { type: "text", content: line, state: "active" };
      }
      return null;
    }
  }

  _normalizeGeminiMessage(msg) {
    if (msg.type === "text" || msg.type === "modelTurn") {
      return {
        type: "assistant",
        state: "active",
        content: [{ type: "text", text: msg.text || msg.content || "" }],
        usage: msg.usage || {},
        raw: msg,
      };
    }
    if (msg.type === "toolCall" || msg.type === "tool_call") {
      return {
        type: "assistant",
        state: "tool_use",
        content: [{ type: "tool_use", name: msg.name || msg.toolName, input: msg.args || msg.input }],
        usage: {},
        raw: msg,
      };
    }
    if (msg.type === "toolResult" || msg.type === "tool_result") {
      return {
        type: "tool_result",
        content: [{ type: "tool_result", content: msg.output || msg.content }],
        raw: msg,
      };
    }
    if (msg.type === "thinking") {
      return {
        type: "assistant",
        state: "active",
        content: [{ type: "thinking", thinking: msg.text || msg.content || "" }],
        usage: {},
        raw: msg,
      };
    }
    return { type: msg.type || "unknown", raw: msg };
  }

  getSessionFileInfo(workDir) {
    return {
      dir: path.join(os.homedir(), ".gemini", "sessions"),
      pattern: "*.json",
      format: "gemini-session",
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
      "gemini-3.1-pro-preview": { inputPer1k: 0.00125, outputPer1k: 0.01 },
      "gemini-3-pro-preview": { inputPer1k: 0.00125, outputPer1k: 0.01 },
      "gemini-3-flash-preview": { inputPer1k: 0.000075, outputPer1k: 0.0003 },
      "gemini-2.5-pro": { inputPer1k: 0.00125, outputPer1k: 0.01 },
      "gemini-2.5-flash": { inputPer1k: 0.000075, outputPer1k: 0.0003 },
    };
    return rates[modelVariant] || rates["gemini-3-flash-preview"];
  }
}

module.exports = { GeminiAdapter };
