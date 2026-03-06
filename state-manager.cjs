"use strict";

/**
 * StateManager — owns core workflow state.
 *
 * Extracted from server.cjs to separate state management from orchestration
 * logic. Broadcasting is handled by WsServer.
 *
 * Fields owned:
 *   running, phase, goal, model, terminalCount, iterations, currentIteration,
 *   sessions, stopped, reviewDone, workflowStartedAt, postChecks
 */
class StateManager {
  constructor() {
    this.running = false;
    this.phase = "idle"; // "planning", "build", "review", "iteration", "postcheck", "idle"
    this.goal = "";
    this.model = "sonnet";
    this.terminalCount = "auto";
    this.iterations = 0;        // total iterations requested
    this.currentIteration = 0;  // 0 = initial build, 1+ = improvement iterations
    this.sessions = [];
    this.stopped = false;
    this.reviewDone = false;
    this.workflowStartedAt = null;
    this.postChecks = null;     // array of {check, pass, msg} after post-checks run
  }

  /**
   * Return the subset of init data that StateManager owns,
   * for late-joining clients.
   */
  toInitData() {
    return {
      running: this.running,
      goal: this.goal,
      terminalCount: this.terminalCount,
      model: this.model,
      iterations: this.iterations,
      currentIteration: this.currentIteration,
      phase: this.phase,
      reviewDone: this.reviewDone,
      postChecks: this.postChecks,
      sessions: this.sessions,
      workflowStartedAt: this.workflowStartedAt,
    };
  }
}

module.exports = { StateManager };
