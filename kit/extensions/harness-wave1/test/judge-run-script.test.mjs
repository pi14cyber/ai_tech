import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { makeJudgeRunScriptTool, judgeScratchDir, registerJudgeRunScript } from '../lib/judge-run-script.js';
test('judge_run_script writes into judge scratch and runs via workspace-write sandbox rooted at scratch', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'judge-run-'));
  try {
    const gates=path.join(root,'hub','.state','result-gate','gates'); fs.mkdirSync(gates,{recursive:true}); fs.writeFileSync(path.join(gates,'g.json'),JSON.stringify({acceptance:{judgeSessionId:'judge-1'}}));
    let got=null;
    const shell={ resolve(req){got=req; return {id:'spec'};}, async execute(){ return {async result(){ return {exitCode:0,stdout:{text:'ok'},stderr:{text:''},sandbox:{mode:'workspace-write',denied:false}}; }}; } };
    const tool=makeJudgeRunScriptTool({root,shell});
    const out=await tool.execute({language:'powershell',script:'Write-Output ok'},{agent:{id:'judge-1'},signal:{aborted:false}});
    assert.match(out,/exitCode=0/); assert.equal(got.sandboxPolicy.mode,'workspace-write'); assert.equal(got.workdir,judgeScratchDir(root,'judge-1')); assert.ok(got.command.includes(judgeScratchDir(root,'judge-1'))); assert.ok(fs.readdirSync(judgeScratchDir(root,'judge-1')).some(f=>f.endsWith('.ps1')));
    await assert.rejects(()=>tool.execute({script:'x'},{agent:{id:'not-judge'},signal:{aborted:false}}),/только активному судье/);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});

test('registerJudgeRunScript stays registered when ctx.get(shell) is unavailable and resolves shell via agentPresets.serviceFor', async () => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'judge-run-reg-'));
  try {
    const gates=path.join(root,'hub','.state','result-gate','gates'); fs.mkdirSync(gates,{recursive:true}); fs.writeFileSync(path.join(gates,'g.json'),JSON.stringify({acceptance:{judgeSessionId:'judge-2'}}));
    let def=null;
    const fakeShell={resolve(req){return req;},async execute(){return {async result(){return {exitCode:7,stdout:{text:'from-service'},stderr:{text:''},sandbox:{mode:'workspace-write',denied:false}};}};}};
    const ctx={tools:{register(d){def=d;return ()=>{}}},effect(fn){fn();},get(n){if(n==='shell')return undefined;if(n==='agentPresets')return {serviceFor(agent,key){return key==='shell'?fakeShell:undefined;}};return undefined;}};
    assert.equal(registerJudgeRunScript(ctx,{root}),true); assert.ok(def);
    const out=await def.execute({language:'python',script:'print(1)'},{agent:{id:'judge-2'},signal:{aborted:false}});
    assert.match(out,/from-service/); assert.match(out,/exitCode=7/);
  } finally { fs.rmSync(root,{recursive:true,force:true}); }
});
