# Tomato: food delivery and rider dispatch backend

## Run
Needs Node 20.6+, MongoDB Atlas (or a replica set, for transactions) and Redis 6.2+.

    npm install
    cp .env.example .env   # fill in values
    npm test
    npm run dev

## API
OpenAPI UI at /docs. Errors are {error:{code,message}}. Tracking is SSE on GET /api/orders/:id/track
(Bearer header, or ?token= for browser EventSource).

The brief does not fix the order body. Accepted: restaurant_id, items [{item_id, qty}], dropoff {lat,lng}.
Eval restaurants accept any item at 10000 paise. A replayed webhook id returns 200 {duplicate:true} and changes nothing;
a signature older than 5 minutes is rejected.

## Deploy
Build with the Dockerfile. Set MONGO_URI, REDIS_URL, JWT_SECRET, WEBHOOK_SECRET=whsec_aiopen_r2_test,
EVAL_HOOKS=true. Optional: ANTHROPIC_API_KEY (else template answers), BATCHING=true.
Redis should use maxmemory-policy noeviction.

## Tests and simulator
npm test; with a running server: BASE_URL=http://localhost:3000 npm test, or npm run simulate.

## Walkthrough
Double assignment: a unique index allows one live offer per order; accept updates offer and order in one
transaction, conditional on PENDING and riderId null. Capacity is a conditional increment at offer time.

Accept after timeout: the update requires expiresAt in the future, so it returns 409. The offer is released
(by delayed job or sweeper) and another rider is tried.

Location scale: 100 riders at 5 s is 20 writes/s; 10,000 riders is 2,000/s. Each ping is GEOADD (O(log N))
plus ZADD in Redis, then one indexed MongoDB read for the rider's active orders. To go further, cache active
orders in Redis and shard GEO keys by city or cell.

## Limits
Batching only prefers one rider for nearby orders from the same restaurant; ETA ignores the extra stop.
Surge mode (over SURGE_AT=20 waiting orders) widens the radius to 8 km and enables batching. ETA is straight-line distance at 20 km/h.
