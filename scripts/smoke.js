// Checks each requirement against a running server (needs EVAL_HOOKS=true)
import crypto from 'node:crypto';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = async (path, token, body, headers = {}) => {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers } });
  return { s: r.status, d: await r.json().catch(() => null) };
};
let failed = 0;
const check = (name, ok) => { console.log(ok ? 'PASS' : 'FAIL', name); if (!ok) failed++; };
const near = { lat: 12.9716, lng: 77.5946 };
const { d: a } = await call('/api/eval/actors', '', { riders: 2, restaurants: 1, customers: 2, near, rider_capacity: 2 });
const [c, other] = a.customers, [shop] = a.restaurants;
const key = { 'idempotency-key': crypto.randomUUID() }, body = { restaurant_id: shop.id, items: [{ item_id: '1', qty: 1 }], dropoff: near };
const first = await call('/api/orders', c.token, body, key), again = await call('/api/orders', c.token, body, key);
const id = first.d.id;
check('idempotent order', first.s === 201 && again.d.id === id && first.d.total > 0);
check('other customer blocked', (await call(`/api/orders/${id}`, other.token)).s === 403);
const status = (s, t = shop.token) => call(`/api/orders/${id}/status`, t, { status: s });
check('no accept before payment', (await status('ACCEPTED')).s === 409);

const event = { id: crypto.randomUUID(), type: 'payment.succeeded', data: { order_id: id, amount: first.d.total } };
const t = Math.floor(Date.now() / 1000);
const sig = crypto.createHmac('sha256', 'whsec_aiopen_r2_test').update(`${t}.${JSON.stringify(event)}`).digest('hex');
const pay = v => call('/api/payments/webhook', '', event, { 'x-signature': `t=${t},v1=${v}` });
check('forged webhook rejected', (await pay('00')).s === 401);
check('signed webhook accepted', (await pay(sig)).s === 200);
check('replay has no effect', (await pay(sig)).d.duplicate === true);
check('illegal transition rejected', (await status('DELIVERED')).s === 409);

for (const r of a.riders) await call(`/api/riders/${r.id}/location`, r.token, near);
await status('ACCEPTED'); await status('READY');
const offered = async () => {
  for (let i = 0; i < 20; i++, await sleep(500))
    for (const r of a.riders) {
      const o = (await call(`/api/riders/${r.id}/offers`, r.token)).d.offers[0];
      if (o) return { r, o };
    }
};
const one = await offered();
check('rider gets offer', !!one);
await sleep(31_000);
const accept = x => call(`/api/riders/${x.r.id}/offers/${x.o.offer_id}/accept`, x.r.token, {});
check('late accept rejected', (await accept(one)).s === 409);
for (const r of a.riders) await call(`/api/riders/${r.id}/location`, r.token, near);
const two = await offered();
check('moves to next rider', !!two && two.r.id !== one.r.id);
check('accept works', (await accept(two)).s === 200);

const stream = await fetch(`${BASE}/api/orders/${id}/track`, { headers: { authorization: `Bearer ${c.token}` } });
const reader = stream.body.getReader(), decode = new TextDecoder();
let text = decode.decode((await reader.read()).value);
await call(`/api/riders/${two.r.id}/location`, two.r.token, near);
text += decode.decode((await reader.read()).value);
check('live tracking with ETA', text.includes('event: location') && text.includes('etaMinutes'));
await reader.cancel();
const help = await call('/api/support/ask', c.token, { question: 'where is my order?', order_id: id });
check('support answer uses real status', help.d.status === 'READY' && help.d.answer.includes('READY'));
check('API docs served', (await fetch(`${BASE}/docs/`)).ok);
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
