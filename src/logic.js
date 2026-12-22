import crypto from 'node:crypto';

// from -> { to: roles allowed }
export const FLOW = {
  PLACED: { ACCEPTED: ['restaurant'], CANCELLED: ['customer', 'restaurant', 'admin'] },
  ACCEPTED: { READY: ['restaurant'], CANCELLED: ['restaurant', 'admin'] },
  READY: { PICKED_UP: ['rider'], CANCELLED: ['admin'] },
  PICKED_UP: { DELIVERED: ['rider'] }
};
export const canMove = (from, to, role) => FLOW[from]?.[to]?.includes(role) ?? false;

export const sign = (body, secret) => crypto.createHmac('sha256', secret).update(body).digest('hex');
export function verify(body, signature = '', secret) {
  const a = Buffer.from(sign(body, secret)), b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function km([lng1, lat1], [lng2, lat2]) {
  const r = d => d * Math.PI / 180;
  const h = Math.sin(r(lat2 - lat1) / 2) ** 2 +
    Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
// Straight-line estimate at 20 km/h
export const etaMinutes = (...points) =>
  Math.ceil(points.slice(1).reduce((s, p, i) => s + km(points[i], p), 0) * 3);

export function verifyWebhook(raw, header = '', secret, now = Date.now() / 1000) {
  const p = Object.fromEntries(header.split(',').map(x => x.split('=')));
  if (!/^\d+$/.test(p.t ?? '') || Math.abs(now - p.t) > 300) return false;
  return verify(`${p.t}.${raw}`, p.v1, secret);
}

export function delayReason(o, now = Date.now()) {
  const mins = (from, to) => from ? ((to ?? now) - from) / 60_000 : 0;
  if (o.status === 'CANCELLED') return 'CANCELLED';
  if (o.paymentStatus === 'PENDING') return 'PAYMENT_PENDING';
  if (mins(o.createdAt, o.acceptedAt) > 5) return 'RESTAURANT_ACCEPT_SLOW';
  if (mins(o.acceptedAt, o.readyAt) > 25) return 'KITCHEN_SLOW';
  if (mins(o.readyAt, o.assignedAt) > 3) return 'NO_RIDER_AVAILABLE';
  if (mins(o.assignedAt, o.pickedAt) > 15) return 'PICKUP_SLOW';
  if (mins(o.pickedAt, o.deliveredAt) > 30) return 'TRANSIT_SLOW';
  return 'ON_TIME';
}
