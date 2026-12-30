import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { judgeToolDecision } from '../lib/judge-readonly.js';
test('judge guard: чтение и специальные инструменты можно, общая запись и произвольное исполнение запрещены', () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'judge-ro-')); try { const d=path.join(root,'hub','.state','result-gate','gates'); fs.mkdirSync(d,{recursive:true}); fs.writeFileSync(path.join(d,'s.json'),JSON.stringify({acceptance:{judgeSessionId:'judge-1'}}));
    assert.equal(judgeToolDecision(root,{agent:{id:'other'},name:'write',arguments:{file_path:'x'}}),null);
    for(const name of ['read','grep','glob','send_message']) assert.equal(judgeToolDecision(root,{agent:{id:'judge-1'},name,arguments:{}}),null,name);
    assert.match(judgeToolDecision(root,{agent:{id:'judge-1'},name:'pwsh',arguments:{command:'rm'}}),/judge_run_script/);
    assert.equal(judgeToolDecision(root,{agent:{id:'judge-1'},name:'pwsh',arguments:{command:'git status'}},{sandboxMode:'read-only'}),null);
    assert.equal(judgeToolDecision(root,{agent:{id:'judge-1'},name:'cua_run_code',arguments:{code:'1'}},{sandboxMode:'workspace-write'}),'судья приёмки: инструмент cua_run_code запрещён; вердикт пишется через judge_verdict');
    for (const name of ['write','edit','apply_patch']) {
      const target=path.join(root,'hub','.state','result-gate','acceptance','x.verdict.json');
      assert.match(judgeToolDecision(root,{agent:{id:'judge-1'},name,arguments:{file_path:target,input:'x'}},{sandboxMode:'workspace-write'}),/используй специальный инструмент judge_verdict/,name);
    }
    assert.equal(judgeToolDecision(root,{agent:{id:'judge-1'},name:'judge_verdict',arguments:{}}),null);
    assert.match(judgeToolDecision(root,{agent:{id:'other'},name:'judge_verdict',arguments:{}}),/только активному судье/);
    assert.equal(judgeToolDecision(root,{agent:{id:'judge-1'},name:'judge_run_script',arguments:{}}),null);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
