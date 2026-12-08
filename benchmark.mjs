import assert from 'node:assert/strict';
import { mkdtemp, rm, rmdir, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createWorkflow } from './workflow.mjs';
import { createApp } from './server.mjs';

const dir = await mkdtemp(join(tmpdir(),'deviationdesk-final-'));
const path = join(dir,'large.sqlite');
const total = 50000;
const stamp = '2026-01-01T00:00:00.000Z';
const tokens = Object.fromEntries(['sensor','investigator','qa','operator'].map(role => [role, randomUUID()]));
let server;
try {
  createWorkflow(path).close();
  const sqlite = new DatabaseSync(path);
  const begin = performance.now();
  try {
    sqlite.exec(`
      PRAGMA foreign_keys=ON;
      BEGIN;
      CREATE TEMP TABLE sequence(id INTEGER PRIMARY KEY);
      WITH RECURSIVE n(id) AS (VALUES(1) UNION ALL SELECT id+1 FROM n WHERE id<${total})
        INSERT INTO sequence SELECT id FROM n;
      INSERT INTO deviations(id,sensor,direction,opened,excursion_end,status,owner,capa_owner,due)
        SELECT id,'cold-room-1','high',strftime('%Y-%m-%dT%H:%M:%fZ','2026-01-01',printf('+%d seconds',id*12)),
        strftime('%Y-%m-%dT%H:%M:%fZ','2026-01-01',printf('+%d seconds',id*12+9)),
        CASE id%5 WHEN 0 THEN 'closed' WHEN 1 THEN 'investigating' WHEN 2 THEN 'qa_review'
        WHEN 3 THEN 'capa_open' ELSE 'capa_revision' END,'investigator',
        CASE WHEN id%5 IN(0,3,4) THEN 'operator' END,
        CASE WHEN id%5=3 THEN '2026-02-01T00:00:00.000Z' END
        FROM sequence;
      WITH offsets(sec) AS (VALUES(0),(1),(2),(3),(4),(5),(6),(7),(8),(9))
        INSERT INTO readings(id,sensor,time,temperature)
        SELECT printf('synthetic-%d-%d',id,sec),'cold-room-1',
        strftime('%Y-%m-%dT%H:%M:%fZ','2026-01-01',printf('+%d seconds',id*12+sec)),
        CASE WHEN sec=9 THEN 5 ELSE 8.2+(id%31)/10.0 END FROM sequence CROSS JOIN offsets;
      WITH events(action) AS (VALUES('deviation_opened'),('excursion_ended'))
        INSERT INTO audit(deviation,time,actor,action,detail)
        SELECT id,opened,'sensor',action,'{}' FROM deviations CROSS JOIN events;
      INSERT INTO inbox(deviation,time,recipient,message)
        SELECT id,opened,'investigator','Synthetic notice.' FROM deviations;
      COMMIT;
    `);
    assert.deepEqual(Object.values(sqlite.prepare('PRAGMA quick_check').get()),['ok']);
    assert.equal(sqlite.prepare('PRAGMA foreign_key_check').all().length,0);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM readings').get().n,500000);
  } finally { sqlite.close(); }
  console.log(JSON.stringify({cases:total,readings:500000,auditEvents:100000,notices:50000,
    databaseMB:Number(((await stat(path)).size/1e6).toFixed(1)),buildAndIntegrityCheckMs:Math.round(performance.now()-begin)}));
  server = createApp({path,tokens,clock:() => new Date('2026-12-08T00:00:00.000Z'),scheduler:false});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port;
  async function query(route, opts={}) {
    const res = await fetch(base+route,{...opts,headers:{Authorization:'Bearer '+tokens.investigator,...opts.headers},signal:AbortSignal.timeout(20000)});
    const body = await res.text();
    return {status:res.status,payload:JSON.parse(body),bytes:Buffer.byteLength(body)};
  }
  const {payload:first} = await query('/api/dashboard');
  assert.equal(first.counts.total,total);
  assert.equal(first.counts.overdue,10000);
  assert.equal(first.cases.length,100);
  assert.equal(first.hasMore,true);
  const seen = new Set(first.cases.map(row=>row.id));
  for (const row of (await query('/api/dashboard?before='+first.cases.at(-1).id)).payload.cases) assert.ok(!seen.has(row.id));
  assert.equal((await query('/api/cases?before=1')).payload.length,0);
  assert.equal((await query('/api/inbox')).payload.length,100);
  assert.equal((await query('/api/dashboard',{headers:{Authorization:'Bearer '+tokens.sensor}})).status,403);
  const validations = [
    ['/api/cases/0',{},400], ['/api/cases/50001',{},404],
    ['/api/cases?before=invalid',{},400], ['/api/dashboard',{headers:{Authorization:'Bearer invalid'}},401],
    ['/api/cases/1/approve',{method:'POST',body:'{}'},403],
    ['/api/cases/1/submit',{method:'POST',headers:{Origin:'https://unrelated.invalid'},body:'{}'},403]
  ];
  for (const [route, opts, code] of validations) assert.equal((await query(route,opts)).status,code);
  async function measure(name, route) {
    const count=400, concurrency=24;
    const times=[];
    let next=0, maxBytes=0;
    const start=performance.now();
    await Promise.all(Array.from({length:concurrency},async()=>{
      while(next<count){
        const i=next++;
        const t=performance.now();
        const result=await query(route(i));
        assert.equal(result.status,200);
        maxBytes=Math.max(maxBytes,result.bytes);
        times.push(performance.now()-t);
      }
    }));
    const elapsed=performance.now()-start;
    times.sort((x,y)=>x-y);
    const p=q=>Number(times[Math.ceil(q*count)-1].toFixed(1));
    console.log(JSON.stringify({name,count,concurrency,p50Ms:p(.5),p95Ms:p(.95),maxMs:p(1),maxBytes,
      requestsPerSecond:Math.round(1000*count/elapsed)}));
  }
  await measure('Dashboard',i=>'/api/dashboard?before='+(total-((i*149)%49000)));
  await measure('Case detail',i=>'/api/cases/'+(1+((i*971)%total)));
  await measure('Inbox',i=>'/api/inbox?before='+(total-((i*149)%49000)));
  const mixedStart=performance.now();
  let caseWrites=0;
  const startTime=Date.parse('2026-12-07T00:00:00.000Z');
  const post=(route,role,data)=>query(route,{method:'POST',
    headers:{Authorization:'Bearer '+tokens[role],'Content-Type':'application/json'},body:JSON.stringify(data)});
  await Promise.all([
    measure('Mixed dashboard reads',()=>'/api/dashboard'),
    ...['cold-room-1','cold-room-2'].map(async sensor=>{
      for(let index=0;index<500;index++){
        const reading=await post('/api/readings','sensor',{id:'mixed-'+sensor+'-'+index,sensor,
          time:new Date(startTime+index*1000).toISOString(),temperature:index%50===0?9.4:5.2});
        assert.equal(reading.status,201);
        if(!reading.payload.caseId) continue;
        const casePath='/api/cases/'+reading.payload.caseId;
        assert.equal((await post(casePath+'/submit','investigator',{
          investigation:'Synthetic concurrent write benchmark.'
        })).status,200);
        assert.equal((await post(casePath+'/approve','qa',{
          plan:'Synthetic corrective action.',due:'2026-12-09T00:00:00.000Z',windowMinutes:2
        })).status,200);
        caseWrites+=2;
      }
    })
  ]);
  assert.equal(caseWrites,40);
  console.log(JSON.stringify({mixedReadingWrites:1000,mixedCaseTransitions:caseWrites,
    mixedElapsedMs:Math.round(performance.now()-mixedStart)}));
} finally {
  if(server) await new Promise(resolve=>server.close(resolve));
  for(const suffix of ['','-wal','-shm']) await rm(path+suffix,{force:true});
  await rmdir(dir);
}
