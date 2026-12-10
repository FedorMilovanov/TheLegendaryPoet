import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readIntrinsicSize } from '../lib/image-metrics.mjs';
import { selectDecoder } from '../validate-image-integrity.mjs';
import { replay, nextShot } from '../lib/clip-shot-state.mjs';
const plan = (shot='A', extra={}) => ({type:'plan',shot,brief:'One photograph',function:'intro',composition:shot,camera:'low',ratio:[16,9],refs:[],historyRequired:false,identityRequired:false,...extra});
const route = (extra={}) => ({type:'route',route:'chat',medium:'chatgpt',session:'old',method:'context',capability:'contextual',...extra});
const start = (attempt='a1',extra={}) => ({type:'start',attempt,shot:'A',route:'chat',outputs:1,confirmedRefs:[],briefEvidence:'single shot described',...extra});
const reject = (attempt='a1',d='collage') => ({type:'finish',attempt,candidates:[{id:attempt+'-c',verdict:'reject',defects:[d],review:'observed defect'}]});
const pass = (attempt='a1',extra={}) => ({type:'finish',attempt,candidates:[{id:attempt+'-c',verdict:'pass',defects:[],review:'pixels checked',qa:{scene:true,standalone:true,distinct:true,realism:true,history:'na',identity:'na'},file:{path:'x.png',sha256:'a'.repeat(64),width:1920,height:1080,decoded:true},...extra}]});
const initial = [plan(),plan('B'),route()];
const retry = start('a2',{change:'composition',changeEvidence:'changed camera'});
const grant = (turn='g1', extra={}) => ({type:'task-mode',turn,mode:'generate',route:'chat',shots:['A','B'],maxOutputs:2,ownerEvidence:'explicit owner image order',...extra});
const audit = (turn='audit1') => ({type:'task-mode',turn,mode:'audit',ownerEvidence:'owner requested audit only'});
const facialQA = {gaze:true,mouth:true,faceGeometry:true,faceScale:true};
const blocked = [...initial,start(),reject(),retry,reject('a2')];
test('clip: one job, persisted active attempt prevents new start',()=> {
  assert.throws(()=>replay([...initial,start(),start('a2',{shot:'B'})]),/unfinished/);
  assert.equal(nextShot(replay([...initial,start()]),'chat'),null);
});
test('clip: repeat system fault blocks route across waves and shots',()=>{
  const state=replay(JSON.parse(JSON.stringify(blocked)));
  assert.equal(state.routes[0].blocked,true);
  assert.equal(nextShot(state,'chat'),null);
  assert.throws(()=>replay([...blocked,start('a3',{shot:'B',change:'composition',changeEvidence:'new wording'})]),/route blocked/);
});
test('clip: first fault requires recorded material correction',()=>assert.throws(()=>replay([...initial,start(),reject(),start('a2')]),/material change/));
test('clip: renaming route cannot clear block',()=>assert.throws(()=>replay([...blocked,route({route:'renamed'})]),/already registered/));
test('clip: changed route pilot leaves original blocked',()=>{
  const s=replay([...blocked,route({route:'fresh',session:'new',pilotFor:'chat',changeEvidence:'opened new session'}),start('a3',{route:'fresh'}),pass('a3')]);
  assert.equal(s.routes[0].blocked,true); assert.equal(s.routes[1].pilotPassed,true);
  assert.equal(nextShot(s,'fresh'),'B');
});
test('clip: reference evidence is required, not the name alone',()=>{
  assert.throws(()=>replay([plan('A',{identityRequired:true}),route()]),/identity master/);
  const e=[plan('A',{identityRequired:true,refs:[{id:'portrait',role:'identity',source:'museum'}]}),route()];
  assert.throws(()=>replay([...e,start()]),/not confirmed/);
  assert.throws(()=>replay([...e,start('a1',{confirmedRefs:['portrait']})]),/delivery evidence/);
});
test('clip: historic claim needs source and checked applicability',()=>{
  assert.throws(()=>replay([plan('A',{historyRequired:true})]),/historical source/);
  assert.throws(()=>replay([plan('A',{historyRequired:true,historySource:'museum'}),route(),start(),pass()]),/visual QA/);
});
test('clip: wrong ratio, absent file, or failed visual checks cannot pass',()=>{
  const base=pass().candidates[0];
  for(const [extra,pattern] of [[{file:{...base.file,width:1672,height:941}},/aspect ratio/],[{file:undefined},/decoded/],[{qa:{...base.qa,standalone:false}},/visual QA/]]) {
    assert.throws(()=>replay([...initial,start(),pass('a1',extra)]),pattern);
  }
});
test('clip: passed candidate is not owner accepted and is skipped by continue',()=>{
  const events=[...initial,start(),pass()];
  const state=replay(events); assert.equal(state.shots[0].status,'candidate');
  assert.equal(nextShot(state,'chat'),'B');
  assert.throws(()=>replay([...events,start('a2')]),/not eligible/);
  assert.equal(replay([...events,{type:'select',shot:'A',candidate:'a1-c',ownerEvidence:'explicit approval'}]).shots[0].status,'accepted');
});
test('clip: same file cannot close a different shot',()=>assert.throws(()=>replay([...initial,start(),pass(),start('a2',{shot:'B'}),pass('a2')]),/exact file duplicate/));
test('clip: same composition needs explicit intentional repeat',()=>assert.throws(()=>replay([plan(),plan('B',{composition:'A'})]),/composition key/));
test('clip: owner choice on HOLD is recorded but not accepted',()=>{
  const p=pass().candidates[0];
  const s=replay([...initial,start(),{type:'finish',attempt:'a1',candidates:[{...p,verdict:'hold',defects:['format']}]},{type:'select',shot:'A',candidate:'a1-c',ownerEvidence:'choice'}]).shots[0];
  assert.equal(s.chosen,'a1-c');assert.equal(s.accepted,null);assert.equal(s.status,'hold');
});
test('clip: interrupted call remains active until explicit reconciliation',()=>{
  const s=replay([...initial,start(),{type:'abort',attempt:'a1',reason:'no result after interruption'}]);
  assert.equal(s.active,null);assert.equal(nextShot(s,'chat'),'A');
});
test('clip: Arena battle supports two candidates, contextual call does not',()=>{
  assert.throws(()=>replay([...initial,start('a1',{outputs:2})]),/one shot/);
  const s=replay([plan(),route({medium:'arena',route:'arena'}),start('a1',{route:'arena',outputs:2}),{type:'finish',attempt:'a1',candidates:[...reject().candidates,...pass().candidates.map(c=>({...c,id:'second'}))]}]);
  assert.equal(s.shots[0].status,'candidate');assert.equal(s.attempts[0].candidates.length,2);
});
test('clip: aborted attempt and duplicate candidate IDs are not successful output',()=>{
  assert.throws(()=>replay([...initial,start(),{type:'abort',attempt:'a1',reason:'cancelled'},pass()]),/not active/);
  assert.throws(()=>replay([plan(),route({medium:'arena',route:'arena'}),start('a1',{route:'arena',outputs:2}),{type:'finish',attempt:'a1',candidates:[...reject().candidates,...reject().candidates]}]),/candidate ID/);
});

test('clip: explicit stop survives replay and resume never resets route block',()=>{
  const stopped=[...blocked,{type:'stop',ownerEvidence:'stop'}];
  assert.equal(nextShot(replay(stopped),'chat'),null);
  assert.throws(()=>replay([...stopped,start('a3')]),/stopped/);
  const resumed=replay([...stopped,{type:'resume',ownerEvidence:'resume'}]);
  assert.equal(resumed.stopped,false); assert.equal(resumed.routes[0].blocked,true);
});
test('clip: replacement pilot cannot scale on HOLD or failure',()=>{
  const events=[...blocked,route({route:'fresh',session:'new',pilotFor:'chat',changeEvidence:'new session'}),start('a3',{route:'fresh'}),reject('a3','historical')];
  assert.equal(nextShot(replay(events),'fresh'),'A');
  assert.throws(()=>replay([...events,start('a4',{route:'fresh',shot:'B'})]),/clean pilot/);
});
test('clip: technical HOLD can be rechecked without spending a generation',()=>{
  const p=pass().candidates[0];
  const events=[...initial,start(),{type:'finish',attempt:'a1',candidates:[{...p,verdict:'hold',defects:['format']}]},{type:'select',shot:'A',candidate:'a1-c',ownerEvidence:'choice'}];
  const s=replay([...events,{type:'recheck',shot:'A',candidate:'a1-c',file:p.file,qa:p.qa,evidence:'derived exact format and reviewed'}]);
  assert.equal(s.attempts.length,1); assert.equal(s.shots[0].status,'candidate');
  assert.equal(s.shots[0].chosen,'a1-c'); assert.equal(s.shots[0].accepted,null);
});
test('clip: systemic failed candidate cannot be laundered by recheck',()=>{
  const p=pass().candidates[0];
  const events=[...initial,start(),{type:'finish',attempt:'a1',candidates:[{...p,verdict:'hold',defects:['collage']}]}];
  assert.throws(()=>replay([...events,{type:'recheck',shot:'A',candidate:'a1-c',file:p.file,qa:p.qa,evidence:'renamed'}]),/systemic/);
});

test('clip: replay and recheck never mutate persisted events',()=>{
  const p=pass().candidates[0];
  const events=[...initial,start(),{type:'finish',attempt:'a1',candidates:[{...p,verdict:'hold',defects:['format']}]},{type:'recheck',shot:'A',candidate:'a1-c',file:p.file,qa:p.qa,evidence:'normalization checked'}];
  const before=JSON.stringify(events);
  assert.equal(replay(events).shots[0].status,'candidate');
  assert.equal(JSON.stringify(events),before);
  assert.equal(replay(events).shots[0].status,'candidate');
});

test('clip: same medium cannot silently bypass a blocked route with a fresh label',()=>{
  assert.throws(()=>replay([...blocked,route({route:'fresh',session:'new'})]),/replacement pilot/);
});

const cliPath = fileURLToPath(new URL('../clip-shot-controller.mjs', import.meta.url));
function cliFixture(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-controller-test-'));
  const ledger = path.join(dir,'shots.json');
  const cli = (command,event,routeId) => spawnSync(process.execPath,[cliPath,command,ledger,...(routeId?[routeId]:[])],{encoding:'utf8',input:event===undefined?undefined:JSON.stringify(event),timeout:45_000});
  const append = event => {
    const r=cli('append',event);
    assert.equal(r.status,0,r.stderr);
    return JSON.parse(r.stdout);
  };
  try { run({dir,ledger,cli,append}); }
  finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
test('clip CLI: restart, exclusive lock, rejected event and no phantom completion',()=>cliFixture(({dir,ledger,cli,append})=>{
  assert.notEqual(cli('status').status,0);
  assert.equal(fs.existsSync(ledger),false);
  for(const event of [...initial,grant(),start('a1',{turn:'g1'})]) append(event);
  const bytes=fs.readFileSync(ledger,'utf8');
  assert.equal(JSON.parse(cli('status').stdout).active,'a1');
  fs.writeFileSync(ledger+'.lock','existing writer');
  assert.notEqual(cli('append',reject()).status,0);
  assert.equal(fs.readFileSync(ledger,'utf8'),bytes);
  fs.unlinkSync(ledger+'.lock');
  assert.notEqual(cli('append',start('a2',{shot:'B'})).status,0);
  assert.equal(fs.readFileSync(ledger,'utf8'),bytes);
  append(reject()); append({...retry,turn:'g1'}); append(reject('a2'));
  assert.equal(JSON.parse(cli('next',undefined,'chat').stdout).shot,null);
  assert.deepEqual(fs.readdirSync(dir),['shots.json']);
}));
test('clip CLI: fabricated file metadata does not pass and active attempt is retained',()=>cliFixture(({ledger,cli,append})=>{
  for(const event of [...initial,grant(),start('a1',{turn:'g1'})]) append(event);
  const bytes=fs.readFileSync(ledger,'utf8');
  assert.notEqual(cli('append',pass()).status,0);
  assert.equal(fs.readFileSync(ledger,'utf8'),bytes);
  assert.equal(JSON.parse(cli('status').stdout).active,'a1');
}));
test('clip CLI: real file proof and immutable selection',t=>{
  try { selectDecoder(); } catch { t.skip('full image decoder unavailable'); return; }
  cliFixture(({dir,cli,append})=>{
    const source=fileURLToPath(new URL('../../public/images/fet-480.jpg',import.meta.url));
    const file=path.join(dir,'candidate.jpg'); fs.copyFileSync(source,file);
    const {width,height}=readIntrinsicSize(fs.readFileSync(file),'.jpg');
    for(const event of [plan('A',{ratio:[width,height]}),route(),grant('g1',{shots:['A'],maxOutputs:1}),start('a1',{turn:'g1'})]) append(event);
    const p=pass().candidates[0];
    append({type:'finish',attempt:'a1',candidates:[{...p,file:{path:'candidate.jpg',sha256:'f'.repeat(64),width:1,height:1}}]});
    const actual=JSON.parse(cli('status').stdout).attempts[0].candidates[0].file;
    assert.equal(actual.width,width);assert.equal(actual.height,height);
    assert.notEqual(actual.sha256,'f'.repeat(64));
    fs.appendFileSync(file,'changed');
    assert.notEqual(cli('append',{type:'select',shot:'A',candidate:'a1-c',ownerEvidence:'explicit approval'}).status,0);
    assert.equal(JSON.parse(cli('status').stdout).shots[0].accepted,null);
    fs.copyFileSync(source,file);
    append({type:'select',shot:'A',candidate:'a1-c',ownerEvidence:'explicit approval'});
    assert.equal(JSON.parse(cli('status').stdout).shots[0].status,'accepted');
  });
});

test('clip: one successful Arena candidate is not a failed route',()=>{
  const e=[plan(),route({medium:'arena',route:'arena'}),start('a1',{route:'arena',outputs:2}),{type:'finish',attempt:'a1',candidates:[...reject().candidates,...pass().candidates.map(c=>({...c,id:'second'}))]}];
  const r=replay(e).routes[0];assert.equal(r.failures,0);assert.equal(r.pilotPassed,true);
});
test('clip: unavailable identity can be deferred before spending a generation',()=>{
  const e=[plan('A',{identityRequired:true,refs:[{id:'portrait',role:'identity',source:'museum'}]}),plan('B'),route(),{type:'defer',shot:'A',reason:'input unavailable'}];
  assert.equal(nextShot(replay(e),'chat'),'B');
  assert.throws(()=>replay([...e,start()]),/not eligible/);
  assert.equal(nextShot(replay([...e,{type:'release-hold',shot:'A',evidence:'input restored'}]),'chat'),'A');
});
test('clip: technical format HOLD with proven visual QA does not stall replacement pilot',()=>{
  const p=pass('a3').candidates[0];
  const e=[...blocked,route({route:'fresh',session:'new',pilotFor:'chat',changeEvidence:'new session'}),start('a3',{route:'fresh'}),{type:'finish',attempt:'a3',candidates:[{...p,verdict:'hold',defects:['format'],file:{...p.file,width:1672,height:941}}]}];
  const s=replay(e); assert.equal(s.routes[1].pilotPassed,true);assert.equal(s.shots[0].status,'hold');assert.equal(nextShot(s,'fresh'),'B');
});
test('clip: false or absent visual QA cannot clear format-only pilot',()=>{
  const p=pass('a3').candidates[0];
  const e=[...blocked,route({route:'fresh',session:'new',pilotFor:'chat',changeEvidence:'new session'}),start('a3',{route:'fresh'}),{type:'finish',attempt:'a3',candidates:[{...p,verdict:'hold',defects:['format'],qa:undefined,file:{...p.file,width:1672,height:941}}]}];
  assert.equal(replay(e).routes[1].pilotPassed,false);assert.equal(nextShot(replay(e),'fresh'),null);
});
test('clip: after two ordinary failures next skips exhausted shot; owner can request more',()=>{
  const e=[...initial,start(),reject('a1','realism'),start('a2'),reject('a2','realism')];
  assert.equal(nextShot(replay(e),'chat'),'B');
  assert.throws(()=>replay([...e,start('a3')]),/two attempts/);
  assert.equal(replay([...e,start('a3',{ownerVariation:'explicit third attempt'})]).active,'a3');
});
test('clip: pre-registered uncertified same-medium route cannot evade block',()=>{
  const e=[...initial,route({route:'other',session:'new'}),start(),reject(),retry,reject('a2')];
  assert.equal(nextShot(replay(e),'other'),null);
  assert.throws(()=>replay([...e,start('a3',{route:'other'})]),/replacement pilot/);
});
test('clip: existing archive enters review without fabricated generation or acceptance',()=>{
  const p=pass().candidates[0];const e=[...initial,{type:'existing',shot:'A',record:'old-image',provenance:'archive inventory',candidate:{...p,verdict:'hold',defects:['unknown']}}];
  const s=replay(e);assert.equal(s.shots[0].status,'hold');assert.equal(s.attempts[0].kind,'existing');assert.equal(s.routes[0].pilotPassed,false);
  assert.equal(nextShot(s,'chat'),'B');
  assert.equal(replay([...e,{type:'recheck',shot:'A',candidate:p.id,file:p.file,qa:p.qa,evidence:'existing file reviewed'}]).shots[0].status,'candidate');
});

test('clip: historical block imports without invented attempts or successful pilot',()=>{
  const e=[...initial,{type:'block-route',route:'chat',evidence:'prior wave-state documents repeated wrong-scene failures'}];
  const s=replay(e);assert.equal(s.routes[0].blocked,true);assert.equal(s.attempts.length,0);
  assert.equal(nextShot(s,'chat'),null);assert.throws(()=>replay([...e,start()]),/route blocked/);
  assert.throws(()=>replay([...initial,{type:'block-route',route:'chat'}]),/evidence/);
});

// W64: authorization is recorded scope, not automatic interpretation of a conversation.
test('clip: audit/research/prompts-only never authorize new image starts',()=>{
  for(const mode of ['audit','research','prompts-only','animation','montage','delivery']) {
    const e=[...initial,grant(),{...audit(),mode}];
    assert.equal(nextShot(replay(e),'chat'),null);
    assert.throws(()=>replay([...e,start('a1',{turn:'g1'})]),/current task/);
    assert.throws(()=>replay([...e,start('a1',{turn:'audit1'})]),/current task/);
  }
  assert.throws(()=>replay([...initial,{...grant(),mode:'audit'}]),/non-image mode/);
});
test('clip: fresh scope and output budget bind route, shot and current turn',()=>{
  const e=[...initial,route({route:'other',session:'other'}),grant('g1',{shots:['A'],maxOutputs:1})];
  assert.equal(nextShot(replay(e),'other'),null);
  assert.throws(()=>replay([...e,start('a1',{turn:'g1',route:'other'})]),/current task/);
  assert.throws(()=>replay([...e,start('a1',{turn:'g1',shot:'B'})]),/current task/);
  assert.throws(()=>replay([...e,start('a1',{turn:'old'})]),/current task/);
  const used=[...e,start('a1',{turn:'g1'}),{type:'abort',attempt:'a1',reason:'reconciled unknown outcome'}];
  assert.equal(replay(used).task.remaining,0); assert.equal(nextShot(replay(used),'chat'),null);
  assert.throws(()=>replay([...used,start('a2',{turn:'g1'})]),/current task/);
  assert.throws(()=>replay([...used,grant()]),/new task turn/);
  assert.equal(replay([...used,grant('g2',{shots:['A'],maxOutputs:1}),start('a2',{turn:'g2'})]).active,'a2');
});
test('clip: arena two-candidate request consumes both authorized outputs',()=>{
  const e=[plan(),route({medium:'arena',route:'arena'}),grant('g1',{route:'arena',shots:['A'],maxOutputs:1})];
  assert.throws(()=>replay([...e,start('a1',{route:'arena',turn:'g1',outputs:2})]),/budget/);
});
test('clip: owner stop and resume cannot revive prior grant; audit can reconcile active result',()=>{
  const e=[...initial,grant(),start('a1',{turn:'g1'}),audit(),reject()];
  assert.equal(replay(e).active,null);assert.equal(nextShot(replay(e),'chat'),null);
  const stopped=[...initial,grant(),{type:'stop',ownerEvidence:'stop'},{type:'resume',ownerEvidence:'resume'}];
  assert.equal(nextShot(replay(stopped),'chat'),null);
  assert.throws(()=>replay([...stopped,start('a1',{turn:'g1'})]),/current task/);
});
test('clip: facial animation readiness requires explicit visual checks, including format HOLD and recheck',()=>{
  const e=[plan('A',{animationReadyRequired:true}),route(),start()];
  assert.throws(()=>replay([...e,pass()]),/visual QA/);
  const p=pass().candidates[0], qa={...p.qa,...facialQA};
  for(const key of Object.keys(facialQA)) assert.throws(()=>replay([...e,pass('a1',{qa:{...qa,[key]:false}})]),/visual QA/);
  assert.equal(replay([...e,pass('a1',{qa})]).shots[0].status,'candidate');
  const held=[...e,{type:'finish',attempt:'a1',candidates:[{...p,verdict:'hold',defects:['format'],file:{...p.file,width:1672,height:941}}]}];
  assert.equal(replay(held).routes[0].pilotPassed,false);
  assert.throws(()=>replay([...held,{type:'recheck',shot:'A',candidate:p.id,file:p.file,qa:p.qa,evidence:'review'}]),/visual QA/);
  assert.equal(replay([...held,{type:'recheck',shot:'A',candidate:p.id,file:p.file,qa,evidence:'review'}]).shots[0].status,'candidate');
});
test('clip: repeated gaze drift is systemic and requires a changed pilot',()=>{
  const e=[...initial,grant(),start('a1',{turn:'g1'}),reject('a1','gaze-drift')];
  assert.throws(()=>replay([...e,start('a2',{turn:'g1'})]),/material change/);
  const b=[...e,{...retry,turn:'g1'},reject('a2','gaze-drift')];
  assert.equal(replay(b).routes[0].blocked,true);
  assert.throws(()=>replay([...b,grant('g2'),start('a3',{turn:'g2',shot:'B'})]),/route blocked/);
});
test('clip CLI: legacy replay stays readable but new starts require a current task; read-only mode persists',()=>cliFixture(({ledger,cli,append})=>{
  fs.writeFileSync(ledger,JSON.stringify({version:1,events:initial}));
  const before=fs.readFileSync(ledger,'utf8');
  assert.equal(JSON.parse(cli('status').stdout).task,null);
  assert.equal(JSON.parse(cli('next',undefined,'chat').stdout).shot,null);
  assert.notEqual(cli('append',start()).status,0);assert.equal(fs.readFileSync(ledger,'utf8'),before);
  append(grant());append(audit());
  assert.notEqual(cli('append',start('a1',{turn:'g1'})).status,0);
  assert.equal(JSON.parse(cli('next',undefined,'chat').stdout).shot,null);
  append(grant('g2'));append(start('a1',{turn:'g2'}));
  assert.equal(JSON.parse(cli('status').stdout).active,'a1');
}));

// W65: replacement evidence must cover the failed scope, not an easier unrelated shot.
test('clip: unrelated landscape cannot certify a route blocked on facial animation',()=>{
  const f=plan('A',{animationReadyRequired:true});
  const e=[f,plan('B'),route(),grant(),start('a1',{turn:'g1'}),reject('a1','gaze-drift'),
    {...retry,turn:'g1'},reject('a2','gaze-drift'),route({route:'fresh',session:'new',pilotFor:'chat',changeEvidence:'new session'}),
    grant('g2',{route:'fresh'})];
  assert.equal(nextShot(replay(e),'fresh'),'A');
  assert.throws(()=>replay([...e,start('a3',{turn:'g2',route:'fresh',shot:'B'})]),/failed shot/);
  const started=[...e,start('a3',{turn:'g2',route:'fresh'})];
  assert.throws(()=>replay([...started,pass('a3')]),/visual QA/);
  const p=pass('a3').candidates[0];
  const s=replay([...started,pass('a3',{qa:{...p.qa,...facialQA}})]);
  assert.equal(s.routes[1].pilotPassed,true);assert.equal(nextShot(s,'fresh'),'B');
});
test('clip: two distinct failing shots require both scoped pilots before unrelated scale-up',()=>{
  const e=[plan(),plan('B'),plan('C'),route(),grant('g1',{shots:['A','B']}),
    start('a1',{turn:'g1'}),reject('a1','gaze-drift'),
    {...retry,turn:'g1',shot:'B'},reject('a2','wrong-scene'),
    route({route:'fresh',session:'new',pilotFor:'chat',changeEvidence:'new session'}),
    grant('g2',{route:'fresh',shots:['A','B','C'],maxOutputs:3}),
    start('a3',{turn:'g2',route:'fresh'}),pass('a3')];
  let s=replay(e);assert.equal(s.routes[1].pilotPassed,false);assert.equal(nextShot(s,'fresh'),'B');
  assert.throws(()=>replay([...e,start('a4',{turn:'g2',route:'fresh',shot:'C'})]),/failed shot/);
  const p=pass('a4').candidates[0];
  s=replay([...e,start('a4',{turn:'g2',route:'fresh',shot:'B'}),pass('a4',{file:{...p.file,sha256:'b'.repeat(64)}})]);
  assert.equal(s.routes[1].pilotPassed,true);assert.equal(nextShot(s,'fresh'),'C');
});
test('clip: older successful parallel route cannot bypass failed shot scope, but independent shot remains eligible',()=>{
  const e=[plan(),plan('B'),plan('C'),route(),route({route:'parallel',session:'earlier'}),
    grant('g0',{route:'parallel',shots:['C'],maxOutputs:1}),start('p1',{turn:'g0',route:'parallel',shot:'C'}),pass('p1'),
    grant(),start('a1',{turn:'g1'}),reject('a1','gaze-drift'),{...retry,turn:'g1'},reject('a2','gaze-drift'),
    grant('g2',{route:'parallel'})];
  assert.equal(nextShot(replay(e),'parallel'),'B');
  assert.throws(()=>replay([...e,start('p2',{turn:'g2',route:'parallel'})]),/replacement pilot/);
  assert.equal(replay([...e,start('p2',{turn:'g2',route:'parallel',shot:'B'})]).active,'p2');
});
test('clip: a format-only hold cannot certify duplicate bytes across shots',()=>{
  const p=pass().candidates[0],file={...p.file,width:1672,height:941};
  const hold=(attempt,defects=['format'])=>({type:'finish',attempt,candidates:[{...p,id:attempt+'-c',verdict:'hold',defects,file}]});
  const e=[...initial,grant(),start('a1',{turn:'g1'}),hold('a1'),start('a2',{turn:'g1',shot:'B'})];
  assert.throws(()=>replay([...e,hold('a2')]),/exact file duplicate/);
  const s=replay([...e,hold('a2',['format','duplicate-composition'])]);
  assert.equal(s.routes[0].failures,1);
});
test('clip: imported block without known scope needs explicit pilot shots for a new task',()=>{
  const e=[...initial,{type:'block-route',route:'chat',evidence:'historical defect'},route({route:'fresh',session:'new',pilotFor:'chat',changeEvidence:'new session'}),grant('g2',{route:'fresh'})];
  assert.equal(nextShot(replay(e),'fresh'),null);
  assert.throws(()=>replay([...e,start('a1',{turn:'g2',route:'fresh'})]),/documented pilot shot scope/);
  const scoped=[...initial,{type:'block-route',route:'chat',evidence:'historical defect',shots:['A']},route({route:'fresh',session:'new',pilotFor:'chat',changeEvidence:'new session'}),grant('g2',{route:'fresh'})];
  assert.equal(nextShot(replay(scoped),'fresh'),'A');
  assert.throws(()=>replay([...scoped,start('a1',{turn:'g2',route:'fresh',shot:'B'})]),/failed shot/);
});
test('clip: pre-task-mode historical unrelated pilot remains replayable but cannot certify failed shot on new grant',()=>{
  const e=[...blocked,route({route:'fresh',session:'new',pilotFor:'chat',changeEvidence:'new session'}),start('a3',{route:'fresh',shot:'B'}),pass('a3')];
  assert.equal(replay(e).routes[1].pilotPassed,true);
  const scoped=[...e,grant('g2',{route:'fresh'})];
  assert.equal(nextShot(replay(scoped),'fresh'),'A');
  const p=pass('a4').candidates[0];
  assert.equal(replay([...scoped,start('a4',{turn:'g2',route:'fresh'}),pass('a4',{file:{...p.file,sha256:'b'.repeat(64)}})]).routes[1].pilotPending.length,0);
});


// W66: unrelated success cannot erase an outstanding systematic failure.
test('clip: independent success preserves unresolved failure and corrective requirement',()=>{
  const e=[plan(),plan('B'),route(),grant('g1',{maxOutputs:3}),start('a1',{turn:'g1'}),
    reject('a1','gaze-drift'),start('a2',{turn:'g1',shot:'B'}),pass('a2')];
  let s=replay(e);assert.equal(s.routes[0].failures,1);assert.deepEqual(s.routes[0].failureShots,['A']);
  assert.throws(()=>replay([...e,start('a3',{turn:'g1'})]),/material change/);
  s=replay([...e,start('a3',{turn:'g1',change:'reference',changeEvidence:'corrected identity input'}),reject('a3','gaze-drift')]);
  assert.equal(s.routes[0].blocked,true);assert.equal(s.routes[0].failures,2);
  assert.deepEqual(s.routes[0].failureShots,['A']);
});
test('clip: actual successful corrective shot resolves its own failure',()=>{
  const e=[plan(),plan('B'),route(),grant('g1',{maxOutputs:3}),start('a1',{turn:'g1'}),
    reject('a1','gaze-drift'),{...retry,turn:'g1'},pass('a2')];
  let s=replay(e);assert.equal(s.routes[0].failures,0);assert.deepEqual(s.routes[0].failureShots,[]);
  s=replay([...e,start('a3',{turn:'g1',shot:'B'}),reject('a3','wrong-scene')]);
  assert.equal(s.routes[0].blocked,false);assert.equal(s.routes[0].failures,1);
  assert.deepEqual(s.routes[0].failureShots,['B']);
});
test('clip: format-only success on another shot does not erase gaze failure',()=>{
  const p=pass('a2').candidates[0];
  const e=[...initial,grant('g1',{maxOutputs:3}),start('a1',{turn:'g1'}),reject('a1','gaze-drift'),
    start('a2',{turn:'g1',shot:'B'}),{type:'finish',attempt:'a2',candidates:[{...p,verdict:'hold',defects:['format'],file:{...p.file,width:1672,height:941}}]}];
  const s=replay(e);assert.equal(s.routes[0].failures,1);assert.deepEqual(s.routes[0].failureShots,['A']);
});
test('clip: pre-task legacy replay preserves original successful reset semantics',()=>{
  const e=[...initial,start(),reject('a1','gaze-drift'),{...retry,shot:'B'},pass('a2')];
  const s=replay(e);assert.equal(s.routes[0].failures,0);assert.deepEqual(s.routes[0].failureShots,[]);
});
