const routes = `post /api/auth/register
post /api/auth/login
post /api/restaurants
get /api/restaurants
post /api/orders
get /api/orders/{id}
post /api/orders/{id}/status
get /api/orders/{id}/track
post /api/riders/{id}/location
get /api/riders/{id}/offers
post /api/riders/{id}/offers/{offerId}/accept
post /api/riders/{id}/offers/{offerId}/reject
post /api/payments/webhook
post /api/support/ask
get /api/admin/delays
get /api/admin/stats
post /api/eval/actors`;
const point = { lat: 17.38, lng: 78.48 };
const bodies = {
  '/api/auth/register': { email: 'a@b.com', password: 'password123', role: 'customer' },
  '/api/auth/login': { email: 'a@b.com', password: 'password123' },
  '/api/restaurants': { name: 'R', location: point, menu: [{ itemId: '1', name: 'Biryani', price: 20000 }] },
  '/api/orders': { restaurant_id: 'id', items: [{ item_id: '1', qty: 1 }], dropoff: point },
  '/api/orders/{id}/status': { status: 'ACCEPTED' },
  '/api/riders/{id}/location': point,
  '/api/payments/webhook': { id: 'evt_1', type: 'payment.succeeded', data: { order_id: 'id', amount: 20000 } },
  '/api/support/ask': { question: 'Where is my order?', order_id: 'id' },
  '/api/eval/actors': { riders: 5, restaurants: 1, customers: 1, near: point, rider_capacity: 2 }
};
const header = (name) => ({ in: 'header', name, required: true, schema: { type: 'string' } });
const paths = {};
for (const line of routes.split('\n')) {
  const [method, path] = line.split(' ');
  const parameters = [...path.matchAll(/{(\w+)}/g)].map(x => ({ in: 'path', name: x[1], required: true, schema: { type: 'string' } }));
  if (path === '/api/orders') parameters.push(header('Idempotency-Key'));
  if (path.endsWith('webhook')) parameters.push(header('X-Signature'));
  (paths[path] ??= {})[method] = { parameters, responses: { 200: { description: 'OK' }, 400: { description: '{error:{code,message}}' } },
    ...(bodies[path] && method === 'post' && { requestBody: { content: { 'application/json': { example: bodies[path] } } } }) };
}
export const spec = { openapi: '3.0.3', info: { title: 'Tomato Live', version: '1.0.0' }, paths,
  components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }, security: [{ bearer: [] }] };
