import mongoose from 'mongoose';
const { Schema, model } = mongoose;
mongoose.set('toJSON', { virtuals: true });
const id = { type: Schema.Types.ObjectId };
const point = { type: [Number] }; // [lng, lat]

export const User = model('User', new Schema({
  email: { type: String, unique: true, required: true },
  password: { type: String, required: true },
  role: { type: String, enum: ['customer', 'restaurant', 'rider', 'admin'], required: true }
}));

export const Restaurant = model('Restaurant', new Schema({
  ownerId: { ...id, index: true }, name: String, location: point,
  openMenu: Boolean, menu: [{ itemId: String, name: String, price: Number }] // price in paise
}));

export const Rider = model('Rider', new Schema({
  _id: id, capacity: { type: Number, default: 2 }, load: { type: Number, default: 0, min: 0 }
}));

const order = new Schema({
  customerId: id, restaurantId: id, riderId: { ...id, default: null },
  items: [{ _id: false, itemId: String, name: String, price: Number, qty: Number }],
  total: Number, pickup: point, dropoff: point,
  status: { type: String, default: 'PLACED' },
  paymentStatus: { type: String, default: 'PENDING' },
  acceptedAt: Date, readyAt: Date, assignedAt: Date, pickedAt: Date, deliveredAt: Date,
  idemKey: String, bodyHash: String,
  dispatchAt: { type: Date, default: Date.now }
}, { timestamps: true });
order.index({ customerId: 1, idemKey: 1 }, { unique: true });
order.index({ status: 1, riderId: 1, dispatchAt: 1 });
order.index({ riderId: 1, status: 1 });
export const Order = model('Order', order);

const offer = new Schema({
  orderId: id, riderId: id, expiresAt: Date,
  status: { type: String, default: 'PENDING' },
  live: { type: Boolean, default: true }
}, { timestamps: true });
// The database guarantees one live offer/assignment per order
offer.index({ orderId: 1 }, { unique: true, partialFilterExpression: { live: true } });
offer.index({ orderId: 1, createdAt: 1 });
offer.index({ riderId: 1, status: 1 });
offer.index({ status: 1, expiresAt: 1 });
export const Offer = model('Offer', offer);

export const PaymentEvent = model('PaymentEvent', new Schema({
  eventId: { type: String, unique: true }, orderId: id, amount: Number
}, { timestamps: true }));
