import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDraftProvider, createSlackNotifier } from './integrations.mjs';

const context={evidence:[{id:'reading-41',temperature:9.2}],examples:[{id:5,investigation:'Prior case is historical.'}]};
const draft={observations:'A reading was above the upper limit.',hypotheses:'Possible seal leak.',
  missingEvidence:'Inspect the door seal.',readingIds:['reading-41']};
function provider(result) {
  return createDraftProvider({
    url:'https://provider.invalid/v1/chat/completions',key:'fixture-key',model:'fixture-model',
    request:async (_endpoint,options)=>{
      const body=JSON.parse(options.body);
      assert.equal(body.model,'fixture-model');
      assert.equal(options.redirect,'error');
      assert.deepEqual(JSON.parse(body.messages[1].content),context);
      return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});
    }
  });
}
test('draft separates hypotheses, identifies missing evidence and verifies current reading references', async () => {
  const result=await provider(draft)(context);
  assert.match(result,/Hypotheses \(unconfirmed\): Possible seal leak/);
  assert.match(result,/Missing evidence: Inspect the door seal/);
  assert.match(result,/Source readings: reading-41/);
  await assert.rejects(provider({...draft,readingIds:['invented-reading']})(context),/verified reading IDs/);
  await assert.rejects(provider({...draft,missingEvidence:''})(context),/valid sections/);
  await assert.rejects(provider(draft)({...context,evidence:[]}),/no readings/);
});
test('Slack adapter refuses unapproved destinations and rejects delivery failures', async () => {
  assert.throws(()=>createSlackNotifier({url:'https://other.invalid/services/a'}),/incoming webhook/);
  const notice={id:4,deviation:2,recipient:'qa',message:'Synthetic fixture.'};
  const failed=createSlackNotifier({
    url:'https://hooks.slack.com/services/fixture',
    request:async (_endpoint,options)=>{
      assert.match(JSON.parse(options.body).text,/notification 4/);
      assert.equal(options.redirect,'error');
      return new Response('unavailable',{status:503});
    }
  });
  await assert.rejects(failed(notice),/delivery failed/);
});

