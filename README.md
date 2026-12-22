<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:ff4b2b,100:ff416c&height=210&section=header&text=Tomato%20Live&fontSize=64&fontColor=ffffff&animation=fadeIn" width="100%" alt="Tomato Live"/>

<img src="https://readme-typing-svg.demolab.com?font=Fira+Code&size=22&duration=2800&pause=900&color=FF4B2B&center=true&vCenter=true&width=700&lines=Order+dispatch+%2B+live+tracking+backend;One+order%2C+one+rider;Capacity-safe+under+parallel+dispatch;Live+rider+location+with+ETA" alt="Highlights"/>

### 🌐 [Live API] (https://tomato-live-backend-0jig.onrender.com) · 📘 [Swagger Docs] (https://tomato-live-backend-0jig.onrender.com/docs/) · 📄 [OpenAPI Spec](openapi.json)

![Node.js](https://img.shields.io/badge/Node.js-20.19+-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express)
![MongoDB](https://img.shields.io/badge/MongoDB-Atlas-47A248?logo=mongodb&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-GEO-DC382D?logo=redis&logoColor=white)
![BullMQ](https://img.shields.io/badge/Queue-BullMQ-ff4b2b)
![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)

</div>

> A free hosting instance may take a while to answer the first request after being idle.

## 📑 Contents
[Problem](#-the-problem) · [Features](#-features) · [Requirements](#-requirements-coverage) · [Test hooks](#-test-hooks) · [Architecture](#️-architecture) · [Order flow](#-order-lifecycle) · [Dispatch](#-dispatch) · [Tracking](#-live-tracking) · [Data model](#️-data-model) · [API](#-api) · [Run](#-run-it) · [Results](#-test-results) · [Limits](#️-known-limits)

---

## 🎯 The problem
A city with **50,000 food orders a day** needs a free rider assigned within seconds:

| 🚫 Never | ✅ Always |
|---|---|
| One order given to two riders | Nearest free rider is offered first |
| A rider over capacity | Customer sees the rider move, with an ETA |
| A forged or repeated payment counted | Every error in one format |

## ✨ Features
| Area | What it does |
|---|---|
| 🔐 Auth | JWT with four roles: customer, restaurant, rider, admin |
| 🧾 Orders | Strict state machine and idempotent creation |
| 📍 Locations | Redis GEO; riders silent for 60 s go offline |
| 🛵 Dispatch | Queue worker, 30 s offers, capacity-safe |
| 📡 Tracking | Server-Sent Events with live ETA |
| 💳 Payments | HMAC-signed, replay-safe webhook |
| 🤖 Support | Answers from real order data through a tool call, with a template fallback |
| 📈 Extras | Surge-aware search radius, simple batching preference, rate limiting |

## ✅ Requirements coverage
| Rule | Requirement | How it is met |
|---|---|---|
| **M1** | Auth, roles, validation, one error format | JWT for four roles, Zod validation, `{ error: { code, message } }` |
| **M2** | Legal transitions, idempotent creation | State machine, unique `customer + Idempotency-Key` |
| **M3** | Efficient locations, 60 s offline | Redis GEO with a last-seen set |
| **M4** | Nearest rider, 30 s accept, no double assignment | Queue worker, 5 km radius (8 km in surge), transactions, unique index |
| **M5** | Live location, status, ETA | SSE at `/api/orders/:id/track` |
| **M6** | Signed, idempotent payment webhook | HMAC check, unique event id, no accept before payment |
| **M7** | Grounded support, delay reasons | Tool call on real order data, `/api/admin/delays` |
| **G1** | Dispatch race test | `test/race.test.js` (set `BASE_URL`, then `npm test`) |
| **G2** | 200 orders, 100 moving riders | `npm run simulate` |
| **Bonus** | Surge-aware assignment | Wider radius when more than 20 orders wait |
| **Bonus** | Rate limiting | Auth: 20/min per IP. Support: 30/min per IP |
| **Bonus** | Batching | Partial: prefers a rider already collecting nearby, no route planning |

## 🧪 Test hooks
**Create test actors** (needs `EVAL_HOOKS=true`)
```http
POST /api/eval/actors
{ "riders": 2, "restaurants": 1, "customers": 1,
  "near": { "lat": 17.385, "lng": 78.4867 }, "rider_capacity": 2 }
```
```json
{ "riders": [{ "id": "...", "token": "...", "capacity": 2 }],
  "restaurants": [{ "id": "...", "token": "..." }],
  "customers": [{ "id": "...", "token": "..." }] }
```

**Rider offers:** `GET /api/riders/:id/offers` returns `{ "offers": [{ "offer_id": "...", "order_id": "..." }] }`

**Payment webhook:** `POST /api/payments/webhook`
```json
{ "id": "evt_1", "type": "payment.succeeded", "data": { "order_id": "...", "amount": 20000 } }
```
Signed with the `X-Signature` header described under [API](#-api). Order JSON includes `id`, `status` and `total`.

---

## 🏗️ Architecture
```mermaid
flowchart LR
  subgraph Clients
    C[Customer]
    R[Restaurant]
    D[Rider]
    P[Payment provider]
  end
  C & R & D -->|REST + JWT| API[Express API]
  P -->|signed webhook| API
  API --> M[(MongoDB<br/>source of truth)]
  API -->|location pings| G[(Redis GEO)]
  API -->|order READY| Q[BullMQ queue]
  Q --> W[Dispatch worker]
  W --> G
  W --> M
  W --> PS[Redis pub/sub]
  API --> PS
  PS --> API
  API -->|SSE| C
```

## 🔄 Order lifecycle
```mermaid
stateDiagram-v2
  direction LR
  [*] --> PLACED
  PLACED --> ACCEPTED: restaurant, after payment
  ACCEPTED --> READY: restaurant
  READY --> PICKED_UP: rider
  PICKED_UP --> DELIVERED: rider
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  READY --> CANCELLED: admin only
  DELIVERED --> [*]
  CANCELLED --> [*]
```
Any other move returns `409`.

| Cancel when order is | Who can cancel |
|---|---|
| `PLACED` | customer, restaurant, admin |
| `ACCEPTED` | restaurant, admin |
| `READY` | admin |
| `PICKED_UP`, `DELIVERED` | no one |

A paid order that is cancelled is marked `REFUND_DUE`.

## 🛵 Dispatch
```mermaid
sequenceDiagram
  participant R as Restaurant
  participant A as API
  participant W as Worker
  participant D as Rider
  R->>A: status READY
  A->>W: queue job
  W->>W: find nearest free riders
  W->>W: reserve capacity + create offer (one transaction)
  D->>A: GET offers
  alt accepted within 30 s
    D->>A: accept
    A-->>D: order assigned
  else timeout or reject
    W->>W: release capacity, try next rider
  end
```

### The three questions that matter
<details open>
<summary><b>1. How is double assignment prevented?</b></summary>

- A **unique partial index** allows only one live offer per order.
- Rider load goes up through a **conditional atomic update** (`load < capacity`).
- Offer creation and acceptance run in **MongoDB transactions**.
</details>

<details open>
<summary><b>2. What if a rider accepts after the timeout?</b></summary>

Accept requires a `PENDING`, live, unexpired offer. A late accept gets `409`, the slot is freed and the order goes to another rider.
</details>

<details open>
<summary><b>3. How do location writes scale?</b></summary>

Positions go to Redis, not MongoDB.

| Operation | Cost |
|---|---|
| Save a ping in Redis | `O(log N)` |
| Find nearby riders | Redis `GEOSEARCH`, at most 50 returned |
| Surge check | At most 21 index entries by default |

Each ping also does one indexed MongoDB lookup for that rider's active orders.
</details>

**Recovery:** a sweep every 2 seconds expires old offers, retries waiting orders and removes offline riders.

## 📡 Live tracking
`GET /api/orders/:id/track` is a Server-Sent Events stream. Send the token in the `Authorization` header, or as `?token=` from a browser.

| Event | When |
|---|---|
| `snapshot` | On connect: status, location, ETA |
| `status` | The order changes state |
| `assigned` | A rider accepts |
| `location` | The rider sends a ping: location and ETA |

```bash
curl -N -H "Authorization: Bearer <token>" \
  https://tomato-live-backend-0jig.onrender.com/api/orders/<id>/track
```

## 🗄️ Data model
```mermaid
erDiagram
  USER ||--o{ RESTAURANT : owns
  USER ||--o| RIDER : "is"
  USER ||--o{ ORDER : places
  RESTAURANT ||--o{ ORDER : receives
  RIDER ||--o{ ORDER : delivers
  ORDER ||--o{ OFFER : "is offered as"
  RIDER ||--o{ OFFER : gets
  ORDER ||--o{ PAYMENT_EVENT : "paid by"
```

## 📘 API
| Method | Route | Role | Purpose |
|---|---|---|---|
| POST | `/api/auth/register`, `/api/auth/login` | public | Accounts and tokens |
| GET | `/api/restaurants` | public | List restaurants |
| POST | `/api/restaurants` | restaurant | Add restaurant and menu |
| POST | `/api/orders` | customer | Create order (`Idempotency-Key`) |
| GET | `/api/orders/:id` | participant, admin | Order details |
| POST | `/api/orders/:id/status` | by state | Move order state |
| GET | `/api/orders/:id/track` | participant, admin | Live tracking |
| POST | `/api/riders/:id/location` | rider | Location ping |
| GET | `/api/riders/:id/offers` | rider | Open offers |
| POST | `/api/riders/:id/offers/:offerId/accept` or `/reject` | rider | Answer an offer |
| POST | `/api/payments/webhook` | signed | Payment events |
| POST | `/api/support/ask` | customer | "Where is my order?" |
| GET | `/api/admin/delays`, `/api/admin/stats` | admin | Operations |
| POST | `/api/eval/actors` | `EVAL_HOOKS=true` | Test data |

**Error format**
```json
{ "error": { "code": "CONFLICT", "message": "Payment pending" } }
```

<details>
<summary><b>Example: create an order</b></summary>

```http
POST /api/orders
Authorization: Bearer <token>
Idempotency-Key: 7f3c9a12-demo

{ "restaurant_id": "<id>", "items": [{ "item_id": "1", "qty": 2 }],
  "dropoff": { "lat": 17.385, "lng": 78.4867 } }
```
First call: `201`. Same key and body: `200` with the same order. Same key, different body: `409`. Prices are in paise and come from the menu.
</details>

<details>
<summary><b>Payment signature</b></summary>

`X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`

Timestamps older than 5 minutes are rejected, and a repeated event id has no effect.
</details>

<details>
<summary><b>Delay reasons</b></summary>

`PAYMENT_PENDING` · `RESTAURANT_ACCEPT_SLOW` · `KITCHEN_SLOW` · `NO_RIDER_AVAILABLE` · `PICKUP_SLOW` · `TRANSIT_SLOW` · `ON_TIME` · `CANCELLED`
</details>

## 🚀 Run it
```bash
git clone https://github.com/omeshwarreddykona/tomato-live-backend.git
cd tomato-live-backend
npm install
cp .env.example .env   # fill in your values
npm run dev
npm run smoke          # in a second terminal
npm run simulate
```
Needs Node 20.19+, MongoDB (replica set or Atlas) and Redis 6.2+.

| Variable | Required | Purpose |
|---|---|---|
| `MONGO_URI`, `REDIS_URL` | ✅ | Data, locations and queue |
| `JWT_SECRET`, `WEBHOOK_SECRET` | ✅ | Login tokens and payment signatures |
| `EVAL_HOOKS` | for tests | Enables the test data route |
| `GROQ_API_KEY`, `AI_MODEL` | optional | AI-written support answers |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | optional | First admin (password 8+ characters) |

## 📊 Test results
| Test | Result |
|---|---|
| Requirement checks (`npm run smoke`, app run locally) | **14 / 14 passed** |
| 200 orders, 100 riders (Atlas + Redis Cloud, app run locally) | **200 delivered, 0 violations** |
| 300 orders, 100 riders (local MongoDB + Redis) | **300 delivered, 0 violations** |

## 📁 Structure
```
src/
  server.js    startup
  app.js       routes, auth, validation, errors
  dispatch.js  queue worker and offers
  models.js    database schemas
  logic.js     state machine, ETA, signatures, delay reasons
  events.js    pub/sub for tracking
  support.js   AI support
  docs.js      OpenAPI spec
scripts/       smoke checks, load simulator
test/          unit and race tests
```

## ⚠️ Known limits
- ETA uses straight-line distance at 20 km/h.
- Batching only prefers a rider already collecting nearby; it does not plan two-stop routes.
- Payments use a mock provider.
- Support falls back to a template answer if the AI service is unavailable.

<div align="center">

**Built by Kona Omeshwar Reddy** · [GitHub](https://github.com/omeshwarreddykona)

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:ff416c,100:ff4b2b&height=100&section=footer" width="100%" alt=""/>

</div>