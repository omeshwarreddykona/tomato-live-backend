import Redis from 'ioredis';
import { EventEmitter } from 'node:events';
// Redis pub/sub so tracking works across several server instances
export const bus = new EventEmitter().setMaxListeners(0);
const pub = new Redis(process.env.REDIS_URL), sub = new Redis(process.env.REDIS_URL);
sub.subscribe('orders');
sub.on('message', (_, m) => { const e = JSON.parse(m); bus.emit(e.orderId, e); });
export const publish = (orderId, event, data) =>
  pub.publish('orders', JSON.stringify({ orderId: String(orderId), event, data }));
