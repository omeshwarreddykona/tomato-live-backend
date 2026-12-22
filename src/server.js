import dns from 'node:dns';
dns.setServers(['8.8.8.8', '1.1.1.1']);
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { startWorker } from './dispatch.js';

for (const k of ['MONGO_URI', 'REDIS_URL', 'JWT_SECRET', 'WEBHOOK_SECRET'])
  if (!process.env[k]) throw new Error(`Missing ${k}`);

await mongoose.connect(process.env.MONGO_URI);
await Promise.all(Object.values(mongoose.models).map(m => m.init())); // unique indexes before traffic
await startWorker();
createApp().listen(process.env.PORT || 3000, () => console.log('Tomato API running'));
