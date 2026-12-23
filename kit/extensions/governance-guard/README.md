# Governance guard

Host-only DSH bundle `@local/ai-tech-governance-guard`. It registers one
`ctx.tools.guard` that denies a tool call before execution when:

- a path-valued argument points to `.ssh`, `.aws`, `.gnupg`, `.kube`,
  credential files (`id_rsa`, `.npmrc`, `.env` и т. п.) or a private-key file;
- any argument contains a high-confidence token/key pattern or private-key
  header;
- a small existing file passed to a read/search tool contains such a
  high-confidence token pattern (content is never printed);
- a shell call mentions one of these credential paths.

It also registers `tools/pre-execute` for L-03: before a mutating tool
(`write`, `edit`, `apply_patch`, shell) runs, it snapshots git-visible dirty
files and explicit write/edit/apply_patch targets—including ignored files such
as `workspace/n0001_ai_tech/n0001_workspace/artifacts/` reports—under `workspace/n0001_ai_tech/n0001_workspace/artifacts/checkpoints/governance-guard/<stamp>/files/`
with SHA-256 manifest; if the snapshot fails, the mutation is denied. Shell
calls additionally snapshot the small owner-document area under
`workspace/n0001_ai_tech/n0001_workspace/artifacts/` (reports, strategy,
metrics, memory, cases and other files), excluding large archives, caches,
research, sources, hub and tools. External processes and ignored files
outside that area are not covered.

This is the machine-executed part of L-04 for tool calls. It scans small
read-target files only for high-confidence token patterns. It does **not**
classify permissions, track data flows between calls, or cover every
exfiltration channel. It never prints the matched secret.
Denials and snapshot events are appended without secret values to
`workspace/n0001_ai_tech/n0001_workspace/artifacts/metrics/governance-guard.jsonl` for later measurement.

Install in the active DSH profile with Plugins → Add plugin or
`plugin_manager install_bundle` targeting this absolute directory. Check
after installation with a tool call to a synthetic sensitive path; the denial
must mention L-04.

For the reproducible check after the repository path migration run:

```
python kit/extensions/governance-guard/install.py --verify
python kit/extensions/governance-guard/install.py --apply
python kit/extensions/governance-guard/install.py --rollback
```

`--apply` idempotently sets `core.hooksPath=kit/extensions/git-hooks`, saves
the previous value in `.git/ai-tech-governance-install.json`, marks the hook
executable in the git index, and verifies the DSH bundle link. The plugin is
installed only through DSH `plugin_manager`; the CLI script does not edit the
profile.

Minimal read-only role binding and a runner-attested assignment (stage 4):

```
python kit/extensions/governance-guard/role_runner.py bind SESSION_ID \
  --allowed read,grep,glob --expires-at 2026-12-23T12:00:00+03:00
python kit/extensions/governance-guard/role_runner.py unbind SESSION_ID
```

For a bound session the host guard allows only the allowlisted read-only
tools; `write`, `edit`, `pwsh` and other tools are denied with `role-readonly`.
An expired or malformed binding is denied (`role-binding-expired`/`-invalid`).
This is only the enforcement half: a valid `recordedBy=runner` assignment and a
live evaluator pilot have been checked; it remains a local attestation, not a
cryptographic signature of an external runner.
