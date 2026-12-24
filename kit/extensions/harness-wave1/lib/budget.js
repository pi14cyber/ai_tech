// Tool-call budget (#10): a simple per-agent cap on tool calls (fail-closed).
export class ToolCallBudget {
  constructor(max = 0) { this.max = Number(max) || 0; this.used = new Map(); }
  hit(agentId) {
    const id = String(agentId || 'default');
    const n = (this.used.get(id) || 0) + 1;
    this.used.set(id, n);
    return { used: n, max: this.max, exceeded: this.max > 0 && n > this.max };
  }
  snapshot() { return Object.fromEntries(this.used); }
  reset(agentId) { if (agentId === undefined) this.used.clear(); else this.used.delete(String(agentId)); }
}
