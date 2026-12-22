import test from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../scripts/simulate.js';

test('dispatch race: many orders, few riders', { skip: !process.env.BASE_URL }, async () => {
  const r = await run({ orders: 30, riders: 8 });
  assert.deepEqual(r.violations, []);
  assert.equal(r.delivered, 30);
});
