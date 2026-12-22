import mongoose from 'mongoose';
import Redis from 'ioredis';
import { Queue, Worker } from 'bullmq';
import { Order, Offer, Rider } from './models.js';
import { km } from './logic.js';
import { publish } from './events.js';

export const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
export const queue = new Queue('dispatch', {
  connection: redis,
  defaultJobOptions: { removeOnComplete: true, removeOnFail: 100, attempts: 3, backoff: { type: 'exponential', delay: 1000 } }
});

export async function tx(fn) {
  let out;
  await mongoose.connection.transaction(async s => { out = await fn(s); });
  return out;
}

export async function release(filter, status) {
  const offer = await tx(async session => {
    const o = await Offer.findOneAndUpdate({ ...filter, status: 'PENDING', live: true },
      { status, live: false }, { session, returnDocument: 'after' });
    if (!o) return null;
    await Rider.updateOne({ _id: o.riderId }, { $inc: { load: -1 } }, { session });
    await Order.updateOne({ _id: o.orderId }, { dispatchAt: new Date() }, { session });
    return o;
  });
  if (offer) await queue.add('dispatch', { orderId: String(offer.orderId) });
  return offer;
}

export async function dispatch(orderId) {
  const open = { _id: orderId, status: 'READY', riderId: null };
  const order = await Order.findOne(open).lean();
  if (!order || await Offer.exists({ orderId, live: true })) return;
  await Order.updateOne(open, { dispatchAt: new Date(Date.now() + 3_000) });

  // Surge: many orders waiting, so search wider and share trips
  const limit = Number(process.env.SURGE_AT || 20);
  // Count at most limit+1 index entries, so the cost stays constant under a backlog
  const surge = await Order.countDocuments({ status: 'READY', riderId: null }).limit(limit + 1) > limit;
  const near = await redis.geosearch('riders:geo', 'FROMLONLAT', ...order.pickup,
    'BYRADIUS', surge ? 8 : 5, 'km', 'ASC', 'COUNT', 50);
  if (!near.length) return;
  const seen = await redis.zmscore('riders:seen', ...near);
  const recent = await Offer.distinct('riderId', { orderId, createdAt: { $gt: new Date(Date.now() - 300_000) } });
  const tried = new Set(recent.map(String));

  const fresh = near.filter((r, i) => !tried.has(r) && Date.now() - Number(seen[i]) <= 60_000);
  if (surge || process.env.BATCHING === 'true') {
    // Prefer a rider already collecting from this restaurant for a nearby customer
    const peers = await Order.find({ restaurantId: order.restaurantId, status: 'READY', riderId: { $ne: null } }).lean();
    const mates = new Set(peers.filter(p => km(p.dropoff, order.dropoff) <= 2).map(p => String(p.riderId)));
    fresh.sort((a, b) => mates.has(b) - mates.has(a));
  }

  // One query drops full riders, instead of one failed transaction per full rider
  const free = new Set((await Rider.find({ _id: { $in: fresh }, $expr: { $lt: ['$load', '$capacity'] } })
    .select('_id').lean()).map(r => String(r._id)));

  for (const riderId of fresh.filter(r => free.has(r))) {
    try {
      const offer = await tx(async session => {
        const rider = await Rider.findOneAndUpdate(
          { _id: riderId, $expr: { $lt: ['$load', '$capacity'] } },
          { $inc: { load: 1 } }, { session, returnDocument: 'after' });
        if (!rider) return null;
        const still = await Order.updateOne(open, { dispatchAt: new Date(Date.now() + 35_000) }, { session });
        if (!still.matchedCount) throw new Error('ORDER_CHANGED');
        const [o] = await Offer.create([{ orderId, riderId, expiresAt: new Date(Date.now() + 30_000) }], { session });
        return o;
      });
      if (offer) return void await queue.add('expire', { offerId: String(offer._id) }, { delay: 30_000 });
    } catch (e) {
      if (e.code === 11000 || e.message === 'ORDER_CHANGED') return; // another worker won
      throw e;
    }
  }
}

// Recovers lost jobs, retries unassigned orders, drops offline riders
async function sweep() {
  const now = new Date();
  const expired = await Offer.find({ status: 'PENDING', expiresAt: { $lte: now } }).limit(500).lean();
  for (const o of expired) await release({ _id: o._id }, 'EXPIRED');
  const waiting = await Order.find({ status: 'READY', riderId: null, dispatchAt: { $lte: now } })
    .sort({ dispatchAt: 1 }).limit(500).select('_id').lean();
  if (waiting.length) await queue.addBulk(waiting.map(o => ({ name: 'dispatch', data: { orderId: String(o._id) } })));
  const stale = await redis.zrangebyscore('riders:seen', 0, Date.now() - 60_000, 'LIMIT', 0, 1000);
  if (stale.length) await redis.multi().zrem('riders:geo', ...stale).zrem('riders:seen', ...stale).exec();
}

export async function startWorker() {
  new Worker('dispatch', async job => {
    if (job.name === 'sweep') return sweep();
    if (job.name === 'expire') return void await release({ _id: job.data.offerId, expiresAt: { $lte: new Date(Date.now() + 500) } }, 'EXPIRED');
    return dispatch(job.data.orderId);
  }, { connection: redis, concurrency: 20 }).on('failed', (j, e) => console.error(j?.name, e.message));
  const schedule = () => queue.upsertJobScheduler('sweep', { every: 2000 }, { name: 'sweep' });
  await schedule();
  // An in-memory Redis can restart empty, so recreate the sweep after every reconnect
  redis.on('ready', () => schedule().catch(e => console.error('sweep', e.message)));
}
