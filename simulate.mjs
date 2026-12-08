import { env, argv } from 'node:process';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const token = env.DD_SENSOR_TOKEN;
if (!token) throw new Error('Set DD_SENSOR_TOKEN to the sensor access token.');
const raw = argv.slice(2);
const readings = raw.map(Number);
if (!raw.length || raw.some(value => !value.trim()) ||
    readings.some(value => !Number.isFinite(value) || value < -273.15 || value > 100)) {
  throw new Error('Supply temperatures between -273.15 and 100 °C, for example: node simulate.mjs 5 9.1 9.3 5.2');
}
const delay = Number(env.DD_SENSOR_INTERVAL_MS ?? '1000');
if (!Number.isInteger(delay) || delay < 50 || delay > 300000) throw new Error('Invalid sensor interval.');
const port = Number(env.DD_PORT ?? '4387');
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DeviationDesk port.');
for (const [index, reading] of readings.entries()) {
  if (index > 0) await wait(delay);
  const result = await fetch('http://127.0.0.1:' + port + '/api/readings', {
    method: 'POST',
    signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ id: randomUUID(), sensor: env.DD_SENSOR_ID ?? 'cold-room-1',
      temperature: reading })
  });
  const payload = await result.json();
  if (!result.ok) throw new Error(payload.error);
  console.log(reading + ' °C', payload);
}

