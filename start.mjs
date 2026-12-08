import { env } from 'node:process';
import { createApp } from './server.mjs';
import { createDraftProvider, createSlackNotifier } from './integrations.mjs';

const port = Number(env.DD_PORT ?? '4387');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DeviationDesk port.');

const tokens = {
  investigator: env.DD_INVESTIGATOR_TOKEN,
  qa: env.DD_QA_TOKEN,
  operator: env.DD_OPERATOR_TOKEN,
  sensor: env.DD_SENSOR_TOKEN
};
const draftProvider = env.DD_DRAFT_URL ? createDraftProvider({
  url: env.DD_DRAFT_URL, key: env.DD_DRAFT_KEY, model: env.DD_DRAFT_MODEL
}) : undefined;
const slackNotify = env.DD_SLACK_WEBHOOK ? createSlackNotifier({ url: env.DD_SLACK_WEBHOOK }) : undefined;
const app = createApp({ path: env.DD_DB ?? 'deviationdesk.sqlite', tokens, draftProvider, slackNotify });
app.listen(port, '127.0.0.1', () => {
  console.log('DeviationDesk running at http://127.0.0.1:' + app.address().port);
});

