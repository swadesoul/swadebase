import test from 'node:test';
import assert from 'node:assert/strict';
import {makeVoiceReply} from './voice-reply.mjs';
import {makeJarvis} from './jarvis.mjs';
const actor={id:'owner',scopes:['ecosystem:read']};
const source={doc_title:'Site Bible',excerpt:'Deployment is planned, not verified.',evidence_state:'planned'};
const base={guard:async()=>{},search:async()=>({items:[source]})};

test('voice answers from Jarvis first and never calls the CPU model then',async()=>{
  let sent;
  const reply=makeVoiceReply({...base,askJarvis:async(x)=>{sent=x;return {answer:'It is planned and not verified yet.',model:'jarvis/prada/gemma4:latest'}},fetchImpl:()=>assert.fail('CPU model must not be called')});
  const r=await reply(actor,{question:'What is the deployment status?',history:[{role:'user',text:'hi there'},{role:'system',text:'x'}]});
  assert.equal(r.status,'answered');assert.equal(r.model,'jarvis/prada/gemma4:latest');assert.equal(r.paid_fallback,false);
  assert.match(sent.system,/Swarvis/);assert.equal(sent.maxTokens,72);assert.match(sent.prompt,/User: hi there/);assert.doesNotMatch(sent.prompt,/System/);assert.match(sent.prompt,/planned/);
});
test('when Jarvis has no answer the CPU path still runs',async()=>{
  let url;
  const reply=makeVoiceReply({...base,askJarvis:async()=>null,localUrl:'http://127.0.0.1:11448',fetchImpl:async(u)=>{url=u;return Response.json({message:{content:'Local answer.'}})}});
  const r=await reply(actor,{question:'What is the deployment status?'});
  assert.equal(url,'http://127.0.0.1:11448/api/chat');assert.equal(r.model,'llama3.2:3b');
});
test('a Jarvis answer containing a credential is refused',async()=>{
  const reply=makeVoiceReply({...base,askJarvis:async()=>({answer:'use sk-abcdefghijklmnopqrstu now'}),fetchImpl:async()=>new Response('',{status:503})});
  const r=await reply(actor,{question:'What is the deployment status?'});
  assert.equal(r.status,'unavailable');
});
test('quickAnswer: Prada offline means no job is queued',async()=>{
  const calls=[];const pool={query:async(s,a)=>{calls.push(s);return {rows:s.includes('jarvis_workers')?[{enabled:true,age:500}]:[]}}};
  assert.equal(await makeJarvis({pool,guard:async()=>{}}).quickAnswer({prompt:'x'}),null);
  assert.equal(calls.length,1);
});
test('quickAnswer: returns the answer, or cancels after the budget',async()=>{
  let reads=0;const pool={query:async(s)=>{
    if(s.includes('jarvis_workers'))return {rows:[{enabled:true,age:5}]};
    if(s.startsWith('insert'))return {rows:[{id:'j1'}]};
    if(s.startsWith('select status'))return {rows:[reads++>0?{status:'done',worker:'prada',model:'gemma4',result:' hi '}:{status:'claimed'}]};
    return {rows:[]};}};
  assert.deepEqual(await makeJarvis({pool,guard:async()=>{},pollMs:1}).quickAnswer({prompt:'x',waitMs:2000}),{answer:'hi',model:'jarvis/prada/gemma4'});
  const seen=[];const slow={query:async(s)=>{seen.push(s);
    if(s.includes('jarvis_workers'))return {rows:[{enabled:true,age:5}]};
    if(s.startsWith('insert'))return {rows:[{id:'j2'}]};
    if(s.startsWith('select status'))return {rows:[{status:'queued'}]};
    return {rows:[]};}};
  assert.equal(await makeJarvis({pool:slow,guard:async()=>{},pollMs:1}).quickAnswer({prompt:'x',waitMs:30}),null);
  assert.ok(seen.some(s=>s.includes("status='canceled'")));
});
