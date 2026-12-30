import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { makeJudgeVerdictTool, activeJudgeGate } from '../lib/judge-verdict.js';
import { readVerdict, verdictPath } from '../../../operator/tools/acceptance-judge.mjs';

function fixture(root) {
  const sid='session-owner-verdict'; const judge='session-judge-verdict';
  const dir=path.join(root,'hub','.state','result-gate','gates'); fs.mkdirSync(dir,{recursive:true});
  const gate={sessionId:sid,gateId:'abc123',status:'waiting_acceptance',acceptance:{status:'judging',round:1,judgeSessionId:judge}};
  fs.writeFileSync(path.join(dir,sid+'.json'),JSON.stringify(gate));
  return {sid,judge,gate};
}
const good={verdict:'accept',summary:'Требование выполнено и подтверждено фактами',requirements:[{requirement:'Сделать X',status:'met',evidence:'file.js:10, тест прошёл'}]};

test('judge_verdict: активный судья без approval пишет валидный канонический вердикт, который читает result-gate', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'judge-verdict-')); try {
    const {sid,judge,gate}=fixture(root); const tool=makeJudgeVerdictTool({root});
    assert.ok(activeJudgeGate(root,judge));
    const out=await tool.execute(good,{agent:{id:judge},signal:{aborted:false}});
    const expected=verdictPath(root,sid,gate);
    assert.match(out,/вердикт записан и проверен/); assert.ok(out.includes(expected.replace(/\\/g,'/'))||out.includes(expected));
    const got=readVerdict(root,sid,gate); assert.equal(got.ok,true,got.errors.join('; ')); assert.deepEqual(got.value,good);
    assert.ok(fs.existsSync(expected)); assert.ok(!fs.readdirSync(path.dirname(expected)).some(f=>f.includes('.tmp-')));
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('judge_verdict: не-судья и невалидный/неполный вердикт отклоняются, файл не создаётся', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'judge-verdict-bad-')); try {
    const {sid,judge,gate}=fixture(root); const tool=makeJudgeVerdictTool({root}); const expected=verdictPath(root,sid,gate);
    await assert.rejects(()=>tool.execute(good,{agent:{id:'session-other'},signal:{aborted:false}}),/только активному судье/);
    await assert.rejects(()=>tool.execute({...good,requirements:[]},{agent:{id:judge},signal:{aborted:false}}),/невалиден/);
    await assert.rejects(()=>tool.execute({...good,summary:''},{agent:{id:judge},signal:{aborted:false}}),/невалиден/);
    await assert.rejects(()=>tool.execute({...good,requirements:[{requirement:'X',status:'met',evidence:''}]},{agent:{id:judge},signal:{aborted:false}}),/невалиден/);
    assert.equal(fs.existsSync(expected),false);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('judge_verdict: после решения ворот инструмент больше не активен', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'judge-verdict-closed-')); try {
    const {sid,judge,gate}=fixture(root); const tool=makeJudgeVerdictTool({root});
    const gp=path.join(root,'hub','.state','result-gate','gates',sid+'.json');
    fs.writeFileSync(gp,JSON.stringify({...gate,acceptance:{...gate.acceptance,status:'accepted'}}));
    await assert.rejects(()=>tool.execute(good,{agent:{id:judge},signal:{aborted:false}}),/только активному судье/);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
