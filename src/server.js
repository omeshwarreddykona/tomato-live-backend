import dns from 'node:dns';
dns.setServers(['8.8.8.8', '1.1.1.1']);
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { createApp } from './app.js';
import { startWorker } from './dispatch.js';

for (const k of ['MONGO_URI', 'REDIS_URL', 'JWT_SECRET', 'WEBHOOK_SECRET'])
  if (!process.env[k]) throw new Error(`Missing ${k}`);

await mongoose.connect(process.env.MONGO_URI);
await Promise.all(Object.values(mongoose.models).map(m => m.init())); // unique indexes before traffic
// Admins cannot self-register, so the first one comes from the environment
const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (ADMIN_EMAIL && ADMIN_PASSWORD?.length >= 8) await mongoose.models.User.updateOne(
  { email: ADMIN_EMAIL.toLowerCase() },
  { $setOnInsert: { password: await bcrypt.hash(ADMIN_PASSWORD, 10), role: 'admin' } }, { upsert: true });
await startWorker();
createApp().listen(process.env.PORT || 3000, () => console.log('Tomato API running'));
