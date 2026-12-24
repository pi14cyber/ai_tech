// #20: subagent_worktree tool using built-in ctx.worktrees and ctx.subagents (DSH 0.3.0-rc.4).
// The child gets cwd = fresh worktree; the caller is returned to its source checkout.

export function makeWorktreeSubagentTool({ worktrees, subagents, provider = 'spawn', log }) {
  return {
    name: 'subagent_worktree',
    description: 'Start a subagent in a fresh Git worktree: creates branch/checkout via ctx.worktrees, returns the calling session to its source checkout, then starts a subagent with cwd=worktree. Use for isolated experiments; the result is reported by the normal subagent completion notice.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Task for the subagent.' },
        name: { type: 'string', description: 'Optional worktree/branch name.' },
        label: { type: 'string', description: 'Optional child label.' },
        from: { type: 'string', description: 'Optional local revision to branch from (default HEAD).' },
        provider: { type: 'string', description: 'Optional subagent provider (default spawn).' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    timeoutMs: 120000,
    async execute(args, exec) {
      if (!args || typeof args.prompt !== 'string' || !args.prompt.trim()) throw new Error('subagent_worktree: prompt is required');
      const agent = exec?.agent;
      if (!agent) throw new Error('subagent_worktree: requires an Agent call');
      const signal = exec.signal;
      const req = {};
      if (args.name) req.name = args.name;
      if (args.from) req.from = args.from;
      const created = await worktrees.create(agent, req, signal);
      try { await worktrees.exit(agent, signal); } catch (e) { log?.('worktree exit failed: ' + (e?.message || e)); throw e; }
      const act = await subagents.startActivation({
        provider: args.provider || provider,
        label: args.label || ('worktree ' + (args.name || 'subagent')),
        prompt: [{ type: 'text', text: args.prompt }],
        parent: agent,
        signal,
        cwd: created.path,
        delivery: 'parent',
      });
      return 'worktree=' + created.path + '\nbranch=' + created.branch + '\nbase=' + created.baseCommit + '\nagent=' + (act.name || act.childId || '');
    },
  };
}

export function registerWorktreeSubagent(ctx, cfg, log) {
  const get = typeof ctx.get === 'function' ? ctx.get.bind(ctx) : () => undefined;
  const worktrees = get('worktrees');
  const subagents = get('subagents');
  if (!worktrees || !subagents) return false;
  const def = makeWorktreeSubagentTool({ worktrees, subagents, provider: cfg.subagentProvider || 'spawn', log });
  ctx.effect(() => ctx.tools.register(def), 'dsh-harness-wave1: subagent_worktree');
  return true;
}
