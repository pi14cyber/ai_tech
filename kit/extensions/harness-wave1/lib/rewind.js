// /rewind: restore files from governance-guard L-03 pre-mutation snapshots (#24).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function snapshotsDir(root) { return path.join(root, 'hub', '.state', 'governance-guard'); }

export function listSnapshots(root) {
  const base = snapshotsDir(root);
  if (!fs.existsSync(base)) return [];
  const out = [];
  for (const name of fs.readdirSync(base)) {
    const dir = path.join(base, name);
    const mf = path.join(dir, 'manifest.json');
    try {
      if (!fs.statSync(dir).isDirectory() || !fs.existsSync(mf)) continue;
      const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
      out.push({ id: name, createdAt: m.createdAt || '', tool: m.tool || '', count: (m.files || []).length, files: (m.files || []).map((f) => f.path) });
    } catch { /* skip malformed */ }
  }
  return out.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }

export function previewRestore(root, id) {
  const dir = path.join(snapshotsDir(root), id);
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const rows = [];
  for (const f of (m.files || [])) {
    const cur = path.resolve(root, f.path);
    const snap = path.join(dir, 'files', f.path);
    let status = 'restore', sha = '';
    try {
      if (fs.existsSync(cur)) sha = sha256File(cur);
      if (!fs.existsSync(snap)) status = 'no-snapshot';
      else if (sha === f.sha256) status = 'same';
      else if (sha256File(snap) !== f.sha256) status = 'bad-snapshot';
    } catch { status = 'error'; }
    rows.push({ path: f.path, status, current: sha, snapshot: f.sha256 });
  }
  return rows;
}

export function restoreSnapshot(root, id) {
  const dir = path.join(snapshotsDir(root), id);
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const rows = previewRestore(root, id);
  let restored = 0, skipped = 0, failed = 0;
  for (const row of rows) {
    if (row.status === 'same') { skipped++; continue; }
    if (row.status === 'restore') {
      const snap = path.join(dir, 'files', row.path);
      const cur = path.resolve(root, row.path);
      if (!cur.startsWith(path.resolve(root) + path.sep)) { failed++; continue; }
      fs.mkdirSync(path.dirname(cur), { recursive: true });
      fs.copyFileSync(snap, cur);
      restored++;
    } else { failed++; }
  }
  return { restored, skipped, failed, rows };
}
