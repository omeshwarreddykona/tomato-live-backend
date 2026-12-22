import crypto from 'node:crypto';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const SECRET = process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(path, token, body, headers = {}) {
  const res = await fetch(BASE + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { ok: res.ok, data: await res.json().catch(() => null) };
}

export async function run({ orders = 200, riders = 100, timeout = 180_000 } = {}) {
  const near = { lat: 17.385, lng: 78.4867 };
  const { data: a } = await api('/api/eval/actors', null, { riders, restaurants: 10, customers: 20, near, rider_capacity: 2 });
  const winners = new Map(), violations = [], delivered = new Set();
  let done = false;

  const riderLoops = a.riders.map(async r => {
    const active = new Map(); // orderId -> ticks until delivery
    let lastPing = 0;
    while (!done) {
      if (Date.now() - lastPing >= 5000) {
        lastPing = Date.now();
        await api(`/api/riders/${r.id}/location`, r.token, { lat: near.lat + Math.random() / 500, lng: near.lng + Math.random() / 500 });
      }
      for (const [id, ticks] of active) {
        if (ticks > 0) { active.set(id, ticks - 1); continue; }
        await api(`/api/orders/${id}/status`, r.token, { status: 'PICKED_UP' });
        if ((await api(`/api/orders/${id}/status`, r.token, { status: 'DELIVERED' })).ok) { delivered.add(id); active.delete(id); }
      }
      const { data } = await api(`/api/riders/${r.id}/offers`, r.token);
      for (const o of data?.offers ?? []) {
        const res = await api(`/api/riders/${r.id}/offers/${o.offer_id}/accept`, r.token, {});
        if (!res.ok) continue;
        if (winners.has(o.order_id) && winners.get(o.order_id) !== r.id) violations.push(`double ${o.order_id}`);
        winners.set(o.order_id, r.id);
        active.set(o.order_id, 3);
        if (active.size > r.capacity) violations.push(`capacity ${r.id}`);
      }
      await sleep(1000);
    }
  });

  await Promise.all(Array.from({ length: orders }, async (_, i) => {
    const c = a.customers[i % a.customers.length], shop = a.restaurants[i % a.restaurants.length];
    const { data: o } = await api('/api/orders', c.token, { restaurant_id: shop.id, items: [{ item_id: '1', qty: 1 }], dropoff: near },
      { 'idempotency-key': crypto.randomUUID() });
    const raw = JSON.stringify({ id: crypto.randomUUID(), type: 'payment.succeeded', data: { order_id: o.id, amount: o.total } });
    const t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
    await api('/api/payments/webhook', null, raw, { 'x-signature': `t=${t},v1=${v1}` });
    for (const status of ['ACCEPTED', 'READY']) await api(`/api/orders/${o.id}/status`, shop.token, { status });
  }));

  const end = Date.now() + timeout;
  while (delivered.size < orders && Date.now() < end) await sleep(1000);
  done = true;
  await Promise.all(riderLoops);
  return { orders, delivered: delivered.size, violations };
}

if (process.argv[1]?.endsWith('simulate.js')) console.log(await run());
