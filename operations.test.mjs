import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createApp } from './server.mjs';
import { createSlackNotifier } from './integrations.mjs';

test('recovers durable CAPAs and notifications after restart while writes and scheduler checks run together', async () => {
  const dir = await mkdtemp(join(tmpdir(),'deviationdesk-ops-'));
  const path = join(dir,'operations.sqlite');
  const tokens = Object.fromEntries(['sensor','investigator','qa','operator']
    .map(role => [role,'operations-fixture-'+role]));
  const stamp = seconds => new Date(Date.UTC(2026,0,1,0,0,seconds)).toISOString();
  let clockSecond = 11;
  let server;
  let root;
  const attempts = [];
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  const slackNotify = createSlackNotifier({
    url:'https://hooks.slack.com/services/fixture',
    wait: async () => paused,
    request: async (_url, options) => {
      attempts.push(JSON.parse(options.body).text);
      return attempts.length === 1 ? new Response('',{status:429,headers:{'Retry-After':'1'}}) : new Response('ok');
    }
  });
  async function start(scheduler) {
    server = createApp({path,tokens,clock:()=>new Date(stamp(clockSecond)),scheduler,slackNotify,tickMs:15});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    root = 'http://127.0.0.1:'+server.address().port+'/api/';
  }
  async function stop() {
    if (server?.listening) await new Promise(resolve=>server.close(resolve));
  }
  async function api(route,role,data,status = 200) {
    const response = await fetch(root+route,{
      method:data===undefined?'GET':'POST',signal:AbortSignal.timeout(5000),
      headers:{Authorization:'Bearer '+tokens[role],'Content-Type':'application/json'},
      body:data===undefined?undefined:JSON.stringify(data)
    });
    const body = await response.json();
    assert.equal(response.status,status,JSON.stringify(body));
    return body;
  }
  const reading = (sensor,seconds,temperature,status=201) => api('readings','sensor',
    {id:sensor+'-'+seconds,sensor,time:stamp(seconds),temperature},status);
  const action = (id,role,command,data) => api('cases/'+id+'/'+command,role,data);
  const plan = {plan:'Synthetic corrective and preventive action.',due:stamp(20),windowMinutes:2};
  async function until(read, passes) {
    const end=Date.now()+3000;
    do {
      const value=await read();
      if (passes(value)) return value;
      await wait(10);
    } while (Date.now()<end);
    assert.fail('Scheduler did not produce the expected persisted evidence.');
  }
  try {
    await start(false);
    const monitor=(await reading('cold-room-1',1,9)).caseId;
    await reading('cold-room-1',2,5);
    const overdue=(await reading('cold-room-2',1,9)).caseId;
    await reading('cold-room-2',2,5);
    for (const id of [monitor,overdue]) {
      await action(id,'investigator','submit',{investigation:'Observed the synthetic deviation.'});
      await action(id,'qa','approve',plan);
    }
    await action(monitor,'operator','complete',{evidence:'Recorded replacement and fit check.'});
    await stop();
    clockSecond=28;
    await start(true);
    await until(()=>api('inbox','operator'),rows=>rows.some(r=>r.deviation===overdue && r.message.includes('overdue')));
    await until(async()=>attempts.length,count=>count===1);
    const independent = (await reading('cold-room-1',21,1)).caseId;
    assert.equal((await api('cases/'+monitor,'qa')).status,'monitoring');
    assert.equal((await api('cases/'+independent,'qa')).direction,'low');
    const match = (await reading('cold-room-1',22,10)).caseId;
    const revised = await until(()=>api('cases/'+monitor,'qa'),row=>row.status==='capa_revision');
    assert.equal(revised.audit.at(-1).detail.relatedCase,match);
    assert.equal((await reading('cold-room-1',22,10,200)).duplicate,true);
    const late = await api('readings','sensor',
      {id:'late-fixture',sensor:'cold-room-1',time:stamp(21),temperature:5},409);
    assert.match(late.error,/advance/);
    clockSecond=150;
    await Promise.all([
      ...['cold-room-1','cold-room-2'].map(async sensor=>{
        for(let second=50;second<110;second++) await reading(sensor,second,second%3?5:9);
      }),
      (async()=>{for(let i=0;i<25;i++) await api('dashboard','qa');})()
    ]);
    assert.equal((await api('inbox','operator')).filter(r=>r.deviation===overdue && r.message.includes('overdue')).length,1);
    release();
    await until(async()=>attempts.length,count=>count>=2);
    assert.equal(attempts[0],attempts[1]);
  } finally {
    release();
    await stop();
    for (const suffix of ['', '-wal', '-shm']) await rm(path+suffix,{force:true});
    await rmdir(dir);
  }
});

