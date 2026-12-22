<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:ff4b2b,100:ff416c&height=210&section=header&text=Tomato%20Live&fontSize=64&fontColor=ffffff&animation=fadeIn" width="100%" alt="Tomato Live"/>

<img src="https://readme-typing-svg.demolab.com?font=Fira+Code&size=22&duration=2800&pause=900&color=FF4B2B&center=true&vCenter=true&width=700&lines=Order+dispatch+%2B+live+tracking+backend;One+order%2C+one+rider;Capacity-safe+under+parallel+dispatch;Live+rider+location+with+ETA" alt="Highlights"/>

![Node.js](https://img.shields.io/badge/Node.js-20.19+-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express)
![MongoDB](https://img.shields.io/badge/MongoDB-Atlas-47A248?logo=mongodb&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-GEO-DC382D?logo=redis&logoColor=white)
![BullMQ](https://img.shields.io/badge/Queue-BullMQ-ff4b2b)
![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)

**Live API:** _add your URL_ · **Swagger UI:** `/docs` · **Spec:** [openapi.json](openapi.json)

</div>

---

## 🎯 The problem
A city with 50,000 food orders a day needs a free rider assigned within seconds, with **no order given to two riders**, **no rider over capacity**, and live tracking for the customer.

## 📊 Test results
| Test | Result |
|---|---|
| Requirement checks (`npm run smoke`) | **14 / 14 passed** |
| Load: 200 orders, 100 riders (Atlas + Redis Cloud, app run locally) | **200 delivered, 0 violations** |
| Load: 300 orders, 100 riders (local MongoDB + Redis) | **300 delivered, 0 violations** |

## 🏗️ Architecture
```mermaid
flowchart LR
  C[Customer / Restaurant / Rider] -->|REST + JWT| API[Express API]
  P[Payment provider] -->|signed webhook| API
  API --> M[(MongoDB)]
  API -->|location pings| G[(Redis GEO)]
  API -->|order READY| Q[BullMQ queue]
  Q --> W[Dispatch worker]
  W --> G
  W --> M
  W -->|events| PS[Redis pub/sub]
  API --> PS
  PS -->|SSE| C
```

## 🔄 Order lifecycle
```mermaid
stateDiagram-v2
  direction LR
  [*] --> PLACED
  PLACED --> ACCEPTED: paid
  ACCEPTED --> READY
  READY --> PICKED_UP
  PICKED_UP --> DELIVERED
  PLACED --> CANCELLED
  ACCEPTED --> CANCELLED
  READY --> CANCELLED: admin
```

## 🛵 How dispatch works
```mermaid
sequenceDiagram
  participant R as Restaurant
  participant A as API
  participant W as Worker
  participant D as Rider
  R->>A: status READY
  A->>W: queue job
  W->>W: nearest free rider, reserve capacity
  W->>D: offer (30 s)
  alt accepted in time
    D->>A: accept
    A-->>D: assigned
  else timeout or reject
    W->>W: release capacity, try next rider
  end
```

## 🛡️ Engineering decisions
| Challenge | Solution |
|---|---|
| Two workers, one order | Unique index: one live offer per order, plus transactions |
| Rider capacity | Atomic conditional increment when the offer is made |
| Late accept | Rejected with `409`; order moves to another rider |
| Lost queue jobs | Sweeper every 2 s recovers offers and unassigned orders |
| Duplicate orders | `Idempotency-Key` per customer |
| Forged or replayed payments | HMAC-SHA256, 5-minute window, unique event id |
| Offline riders | Excluded after 60 s of silence |

## 📘 API
<details open>
<summary><b>Endpoints</b></summary>

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/auth/register`, `/api/auth/login` | Accounts and tokens |
| GET, POST | `/api/restaurants` | Restaurants and menus |
| POST | `/api/orders` | Create order |
| GET | `/api/orders/:id` | Order details |
| POST | `/api/orders/:id/status` | Move order state |
| GET | `/api/orders/:id/track` | Live tracking (SSE) |
| POST | `/api/riders/:id/location` | Rider ping |
| GET | `/api/riders/:id/offers` | Open offers |
| POST | `/api/riders/:id/offers/:offerId/accept` `/reject` | Answer an offer |
| POST | `/api/payments/webhook` | Payment events |
| POST | `/api/support/ask` | "Where is my order?" |
| GET | `/api/admin/delays`, `/api/admin/stats` | Operations |
| POST | `/api/eval/actors` | Test data (`EVAL_HOOKS=true`) |

Errors: `{ "error": { "code": "...", "message": "..." } }`
</details>

<details>
<summary><b>Example: create an order</b></summary>

```http
POST /api/orders
Authorization: Bearer <token>
Idempotency-Key: 7f3c9a12-demo

{ "restaurant_id": "<id>", "items": [{ "item_id": "1", "qty": 2 }],
  "dropoff": { "lat": 17.385, "lng": 78.4867 } }
```
</details>

## 🚀 Run it
```bash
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
| `EVAL_HOOKS` | for tests | Enables test data route |
| `ANTHROPIC_API_KEY` | optional | AI-written support answers |

## 📁 Structure
```
src/      app (routes), dispatch (worker), models, logic, events, support, docs
scripts/  smoke checks, load simulator
test/     unit and race tests
```

## ⚠️ Known limits
ETA uses straight-line distance at 20 km/h. Order batching is simple and does not plan two-stop routes. Support answers use a template unless an AI key is set.

<div align="center">

**Built by Kona Omeshwar Reddy** · [GitHub](https://github.com/omeshwarreddykona)

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:ff416c,100:ff4b2b&height=100&section=footer" width="100%" alt=""/>
</div>
