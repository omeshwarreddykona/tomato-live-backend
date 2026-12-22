import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import limit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { z } from 'zod';
import { User, Restaurant, Rider, Order, Offer, PaymentEvent } from './models.js';
import { redis, queue, tx, release } from './dispatch.js';
import swagger from 'swagger-ui-express';
import { canMove, verifyWebhook, etaMinutes, delayReason } from './logic.js';
import { bus, publish as emit } from './events.js';
import { answer } from './support.js';
import { spec } from './docs.js';

export const fail = (status, message) => Object.assign(new Error(message), { status });
const oid = z.string().regex(/^[a-f\d]{24}$/i);
const lng = z.number().min(-180).max(180), lat = z.number().min(-85).max(85);
const point = z.union([z.tuple([lng, lat]), z.object({ lat, lng }).transform(p => [p.lng, p.lat])]);

const auth = (...roles) => (req, res, next) => {
  try { req.user = jwt.verify(req.headers.authorization?.split(' ')[1] ?? req.query.token, process.env.JWT_SECRET); }
  catch { throw fail(401, 'Login required'); }
  if (roles.length && !roles.includes(req.user.role)) throw fail(403, 'Forbidden');
  next();
};
const self = (req, res, next) => {
  if (req.params.id !== req.user.id) throw fail(403, 'Forbidden');
  next();
};

export async function viewable(orderId, user) {
  const o = await Order.findById(oid.parse(orderId)).lean();
  if (!o) throw fail(404, 'Order not found');
  const ok = user.role === 'admin' || String(o.customerId) === user.id || String(o.riderId) === user.id ||
    (user.role === 'restaurant' && await Restaurant.exists({ _id: o.restaurantId, ownerId: user.id }));
  if (!ok) throw fail(403, 'Forbidden');
  return o;
}

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet(), cors());
  app.use('/docs', swagger.serve, swagger.setup(spec));
  app.get('/', (req, res) => res.redirect('/docs/'));

  app.post('/api/payments/webhook', express.raw({ type: '*/*' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !verifyWebhook(req.body.toString(), req.get('x-signature'), process.env.WEBHOOK_SECRET))
      throw fail(401, 'Bad or stale signature');
    const e = z.object({ id: z.string(), type: z.string(), data: z.object({ order_id: oid, amount: z.number() }) })
      .parse(JSON.parse(req.body));
    if (e.type !== 'payment.succeeded') return res.json({ ignored: true });
    const { order_id: orderId, amount } = e.data;
    try {
      await tx(async session => {
        await PaymentEvent.create([{ eventId: e.id, orderId, amount }], { session });
        const o = await Order.findById(orderId).session(session);
        if (!o || o.total !== amount) throw fail(422, 'Order or amount mismatch');
        o.paymentStatus = o.status === 'CANCELLED' ? 'REFUND_DUE' : 'PAID';
        await o.save({ session });
      });
    } catch (err) {
      if (err.code !== 11000) throw err;
      return res.json({ received: true, duplicate: true });
    }
    res.json({ received: true });
  });

  app.use(express.json({ limit: '20kb' }));

  const creds = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(8).max(72) });
  const token = u => jwt.sign({ id: String(u._id), role: u.role }, process.env.JWT_SECRET, { expiresIn: '1d' });
  app.use('/api/auth', limit({ windowMs: 60_000, limit: 20 }));

  app.post('/api/auth/register', async (req, res) => {
    const b = creds.extend({ role: z.enum(['customer', 'restaurant', 'rider']) }).parse(req.body);
    const password = await bcrypt.hash(b.password, 10);
    const user = await tx(async session => {
      const [u] = await User.create([{ ...b, password }], { session });
      if (b.role === 'rider') await Rider.create([{ _id: u._id }], { session });
      return u;
    });
    res.status(201).json({ id: user._id, token: token(user) });
  });

  app.post('/api/auth/login', async (req, res) => {
    const b = creds.parse(req.body);
    const u = await User.findOne({ email: b.email });
    if (!u || !await bcrypt.compare(b.password, u.password)) throw fail(401, 'Invalid credentials');
    res.json({ id: u._id, token: token(u) });
  });

  app.post('/api/restaurants', auth('restaurant'), async (req, res) => {
    const b = z.object({ name: z.string().min(1), location: point,
      menu: z.array(z.object({ itemId: z.string(), name: z.string(), price: z.number().int().positive() })).min(1).max(200)
    }).parse(req.body);
    res.status(201).json(await Restaurant.create({ ...b, ownerId: req.user.id }));
  });
  app.get('/api/restaurants', async (req, res) => res.json(await Restaurant.find().limit(50).lean()));

  app.post('/api/orders', auth('customer'), async (req, res) => {
    const key = z.string().min(8).max(100).parse(req.get('idempotency-key'));
    const raw = req.body ?? {};
    const b = z.object({ restaurantId: oid, dropoff: point.optional(),
      items: z.array(z.object({ itemId: z.string(), qty: z.number().int().min(1).max(50) })).min(1).max(50)
    }).parse({
      restaurantId: raw.restaurantId ?? raw.restaurant_id,
      dropoff: raw.dropoff ?? raw.delivery_location,
      items: (raw.items ?? [{ id: 'item' }]).map(i => ({ itemId: String(i.itemId ?? i.item_id ?? i.id ?? i.name), qty: i.qty ?? i.quantity ?? 1 }))
    });
    const bodyHash = crypto.createHash('sha256').update(JSON.stringify(b)).digest('hex');
    const same = { customerId: req.user.id, idemKey: key };
    const replay = o => {
      if (o.bodyHash !== bodyHash) throw fail(409, 'Key reused with a different request');
      res.status(200).json(o);
    };
    const old = await Order.findOne(same);
    if (old) return replay(old);

    const r = await Restaurant.findById(b.restaurantId).lean();
    if (!r) throw fail(404, 'Restaurant not found');
    const menu = new Map(r.menu.map(m => [m.itemId, m]));
    const items = b.items.map(({ itemId, qty }) => {
      const m = menu.get(itemId) ?? (r.openMenu && { name: itemId, price: 10000 });
      if (!m) throw fail(422, `Unknown item ${itemId}`);
      return { itemId, qty, name: m.name, price: m.price };
    });
    const total = items.reduce((s, i) => s + i.price * i.qty, 0);
    try {
      res.status(201).json(await Order.create({ ...same, bodyHash, items, total,
        restaurantId: r._id, pickup: r.location, dropoff: b.dropoff ?? r.location }));
    } catch (e) {
      if (e.code !== 11000) throw e;
      replay(await Order.findOne(same));
    }
  });

  app.post('/api/orders/:id/status', auth(), async (req, res) => {
    const { status } = z.object({ status: z.enum(['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']) }).parse(req.body);
    const o = await viewable(req.params.id, req.user);
    if (!canMove(o.status, status, req.user.role)) throw fail(409, `Cannot move ${o.status} to ${status}`);
    if (status === 'ACCEPTED' && o.paymentStatus !== 'PAID') throw fail(409, 'Payment pending');

    const updated = await tx(async session => {
      const patch = { status, dispatchAt: new Date() };
      const stamp = { ACCEPTED: 'acceptedAt', READY: 'readyAt', PICKED_UP: 'pickedAt', DELIVERED: 'deliveredAt' }[status];
      if (stamp) patch[stamp] = new Date();
      if (status === 'CANCELLED' && o.paymentStatus === 'PAID') patch.paymentStatus = 'REFUND_DUE';
      const next = await Order.findOneAndUpdate(
        { _id: o._id, status: o.status, paymentStatus: o.paymentStatus, riderId: o.riderId },
        patch, { session, returnDocument: 'after' });
      if (!next) throw fail(409, 'Order changed, retry');
      if (status === 'DELIVERED' || status === 'CANCELLED') {
        const offer = await Offer.findOneAndUpdate({ orderId: o._id, live: true },
          { live: false, status: status === 'DELIVERED' ? 'COMPLETED' : 'CANCELLED' }, { session });
        if (offer) await Rider.updateOne({ _id: offer.riderId }, { $inc: { load: -1 } }, { session });
      }
      return next;
    });
    // The sweeper re-queues if this add is lost
    if (status === 'READY') await queue.add('dispatch', { orderId: String(o._id) });
    emit(o._id, 'status', { status });
    res.json(updated);
  });

  app.post('/api/riders/:id/location', auth('rider'), self, async (req, res) => {
    const location = point.parse(req.body?.location ?? req.body);
    await redis.multi().geoadd('riders:geo', ...location, req.user.id)
      .zadd('riders:seen', Date.now(), req.user.id).exec();
    const active = await Order.find({ riderId: req.user.id, status: { $in: ['READY', 'PICKED_UP'] } }).lean();
    for (const o of active) {
      const path = o.status === 'READY' ? [location, o.pickup, o.dropoff] : [location, o.dropoff];
      emit(o._id, 'location', { location, etaMinutes: etaMinutes(...path) });
    }
    res.sendStatus(204);
  });

  app.get('/api/riders/:id/offers', auth('rider'), self, async (req, res) => {
    const list = await Offer.find({ riderId: req.user.id, status: 'PENDING', expiresAt: { $gt: new Date() } }).lean();
    res.json({ offers: list.map(o => ({ offer_id: o._id, order_id: o.orderId })) });
  });

  app.post('/api/riders/:id/offers/:offerId/:action', auth('rider'), self, async (req, res) => {
    const _id = oid.parse(req.params.offerId), mine = { _id, riderId: req.user.id };
    if (req.params.action === 'reject') {
      if (!await release(mine, 'REJECTED')) throw fail(409, 'Offer no longer open');
      return res.json({ rejected: true });
    }
    if (req.params.action !== 'accept') throw fail(404, 'Unknown action');
    const done = await Offer.findOne({ ...mine, status: 'ACCEPTED' });
    if (done) return res.json(done); // safe retry

    const offer = await tx(async session => {
      const o = await Offer.findOneAndUpdate({ ...mine, status: 'PENDING', live: true, expiresAt: { $gt: new Date() } },
        { status: 'ACCEPTED' }, { session, returnDocument: 'after' });
      if (!o) throw fail(409, 'Offer expired or taken');
      const r = await Order.updateOne({ _id: o.orderId, status: 'READY', riderId: null },
        { riderId: req.user.id, assignedAt: new Date() }, { session });
      if (!r.modifiedCount) throw fail(409, 'Order unavailable');
      return o;
    });
    emit(offer.orderId, 'assigned', { riderId: req.user.id });
    res.json(offer);
  });

  const snapshot = async o => {
    const [pos] = o.riderId ? await redis.geopos('riders:geo', String(o.riderId)) : [null];
    const at = pos?.map(Number);
    const eta = at && ['READY', 'PICKED_UP'].includes(o.status)
      ? etaMinutes(...(o.status === 'READY' ? [at, o.pickup, o.dropoff] : [at, o.dropoff])) : null;
    return { status: o.status, location: at ? { lat: at[1], lng: at[0] } : null, etaMinutes: eta };
  };

  app.get('/api/orders/:id', auth(), async (req, res) => {
    const o = await viewable(req.params.id, req.user);
    const { idemKey, bodyHash, __v, ...pub } = o;
    res.json({ id: o._id, ...pub });
  });

  app.get('/api/orders/:id/track', auth(), async (req, res) => {
    const id = String((await viewable(req.params.id, req.user))._id);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const listener = e => send(e.event, e.data);
    bus.on(id, listener);
    const beat = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => { clearInterval(beat); bus.off(id, listener); });
    send('snapshot', await snapshot(await Order.findById(id).lean()));
  });

  app.post('/api/support/ask', auth('customer'), limit({ windowMs: 60_000, limit: 30 }), async (req, res) => {
    const b = z.object({ question: z.string().min(2).max(500), order_id: oid.optional() }).parse(req.body);
    const orderId = b.order_id ?? (await Order.findOne({ customerId: req.user.id }).sort({ _id: -1 }))?.id;
    if (!orderId) throw fail(404, 'You have no orders');
    res.json(await answer(b.question, async () => {
      const order = await viewable(orderId, req.user);
      return { order, eta: (await snapshot(order)).etaMinutes };
    }));
  });

  app.get('/api/admin/delays', auth('admin'), async (req, res) => {
    const orders = await Order.find().sort({ _id: -1 }).limit(500).lean();
    res.json(orders.map(o => ({ order_id: o._id, status: o.status, reason: delayReason(o) })));
  });

  if (process.env.EVAL_HOOKS === 'true') app.post('/api/eval/actors', async (req, res) => {
    const n = z.number().int().min(0).max(500);
    const b = z.object({ riders: n, restaurants: n, customers: n, near: z.object({ lat, lng }), rider_capacity: z.number().int().min(1).max(10).default(2) }).parse(req.body);
    const make = async (role, count) => (await User.insertMany(Array.from({ length: count }, () =>
      ({ email: `${crypto.randomUUID()}@eval.test`, password: '!', role })))).map(u => ({ id: String(u._id), token: token(u) }));
    const riders = await make('rider', b.riders), restaurants = await make('restaurant', b.restaurants), customers = await make('customer', b.customers);
    await Rider.insertMany(riders.map(r => ({ _id: r.id, capacity: b.rider_capacity })));
    await Restaurant.insertMany(restaurants.map(r => ({ _id: r.id, ownerId: r.id, name: 'Eval', location: [b.near.lng, b.near.lat], openMenu: true })));
    res.json({ riders: riders.map(r => ({ ...r, capacity: b.rider_capacity })), restaurants, customers });
  });

  app.get('/api/admin/stats', auth('admin'), async (req, res) =>
    res.json(await Order.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }])));

  app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));

  app.use((err, req, res, next) => {
    const status = err instanceof z.ZodError ? 400 : err.code === 11000 ? 409 : err.status ?? 500;
    if (status === 500) console.error(err);
    const code = { 400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 422: 'UNPROCESSABLE' }[status] ?? 'ERROR';
    const message = status === 500 ? 'Internal error' : err instanceof z.ZodError
      ? err.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') : err.message;
    res.status(status).json({ error: { code, message } });
  });
  return app;
}
