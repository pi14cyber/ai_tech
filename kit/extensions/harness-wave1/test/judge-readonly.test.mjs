import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { judgeToolDecision } from '../lib/judge-readonly.js';
test('judge read-only guard allows reads and only verdict write, denies mutation/exec', () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'judge-ro-')); try { const d=path.join(root,'hub','.state','result-gate','gates'); fs.mkdirSync(d,{recursive:true}); fs.writeFileSync(path.join(d,'s.json'),JSON.stringify({acceptance:{judgeSessionId:'judge-1'}}));
    assert.equal(judgeToolDecision(root,{agent:{id:'other'},name:'write',arguments:{file_path:'x'}}),null);
    for(const name of ['read','grep','glob','send_message']) assert.equal(judgeToolDecision(root,{agent:{id:'judge-1'},name,arguments:{}}),null,name);
    assert.match(judgeToolDecision(root,{agent:{id:'judge-1'},name:'pwsh',arguments:{command:'rm'}}),/read-only песочнице/);
    assert.equal(judgeToolDecision(root,{agent:{id:'judge-1'},name:'pwsh',arguments:{command:'git status'}},{sandboxMode:'read-only'}),null);
    assert.equal(judgeToolDecision(root,{agent:{id:'judge-1'},name:'cua_run_code',arguments:{code:'1'}},{sandboxMode:'read-only'}),'read-only судья: инструмент cua_run_code запрещён; разрешены только чтение и read-only PowerShell');
    assert.equal(judgeToolDecision(root,{agent:{id:'judge-1'},name:'edit',arguments:{file_path:path.join(root,'hub','.state','result-gate','acceptance','x.verdict.json')}}),null);
    assert.match(judgeToolDecision(root,{agent:{id:'judge-1'},name:'write',arguments:{file_path:path.join(root,'x.txt')}}),/verdict JSON/);
    assert.equal(judgeToolDecision(root,{agent:{id:'judge-1'},name:'write',arguments:{file_path:path.join(root,'hub','.state','result-gate','acceptance','x.verdict.json')}}),null);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
