import test from 'node:test';
import assert from 'node:assert/strict';
import { canMove, sign, verify, km } from '../src/logic.js';

test('state machine rejects illegal moves', () => {
  assert.ok(canMove('PLACED', 'ACCEPTED', 'restaurant'));
  assert.ok(!canMove('PLACED', 'DELIVERED', 'rider'));
  assert.ok(!canMove('DELIVERED', 'CANCELLED', 'admin'));
});
test('webhook signature', () => {
  assert.ok(verify('a', sign('a', 's'), 's'));
  assert.ok(!verify('b', sign('a', 's'), 's'));
});
test('distance', () => assert.ok(Math.abs(km([0, 0], [0, 1]) - 111.2) < 0.5));

import { verifyWebhook, delayReason } from '../src/logic.js';
test('timestamped webhook rejects forged and stale', () => {
  const h = `t=1000,v1=${sign('1000.{}', 's')}`;
  assert.ok(verifyWebhook('{}', h, 's', 1010));
  assert.ok(!verifyWebhook('{ }', h, 's', 1010));
  assert.ok(!verifyWebhook('{}', h, 's', 2000));
});
test('delay reason', () => assert.equal(delayReason({ paymentStatus: 'PENDING' }), 'PAYMENT_PENDING'));
