import test from 'node:test';
import assert from 'node:assert/strict';
import { replay, nextShot } from '../lib/clip-shot-state.mjs';
const plan = (shot='A', extra={}) => ({type:'plan',shot,brief:'One photograph',function:'intro',composition:shot,camera:'low',ratio:[16,9],refs:[],historyRequired:false,identityRequired:false,...extra});
const route = (extra={}) => ({type:'route',route:'chat',medium:'chatgpt',session:'old',method:'context',capability:'contextual',...extra});
const start = (attempt='a1',extra={}) => ({type:'start',attempt,shot:'A',route:'chat',outputs:1,confirmedRefs:[],briefEvidence:'single shot described',...extra});
const reject = (attempt='a1',d='collage') => ({type:'finish',attempt,candidates:[{id:attempt+'-c',verdict:'reject',defects:[d],review:'observed defect'}]});
const pass = (attempt='a1',extra={}) => ({type:'finish',attempt,candidates:[{id:attempt+'-c',verdict:'pass',defects:[],review:'pixels checked',qa:{scene:true,standalone:true,distinct:true,realism:true,history:'na',identity:'na'},file:{path:'x.png',sha256:'a'.repeat(64),width:1920,height:1080,decoded:true},...extra}]});
const initial = [plan(),plan('B'),route()];
const retry = start('a2',{change:'composition',changeEvidence:'changed camera'});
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
