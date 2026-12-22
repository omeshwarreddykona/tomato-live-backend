import { delayReason } from './logic.js';

const text = (o, eta) => `Order ${o._id} is ${o.status}. ` +
  (eta != null ? `Estimated arrival in ${eta} minutes. ` : '') +
  `Delay check: ${delayReason(o).replaceAll('_', ' ').toLowerCase()}.`;

// The model must call the tool; its reply is rejected if it names any other status
export async function answer(question, lookup) {
  const { order, eta } = await lookup();
  const fallback = { answer: text(order, eta), status: order.status, reason: delayReason(order), source: 'template' };
  if (!process.env.ANTHROPIC_API_KEY) return fallback;
  const tools = [{ name: 'get_order', description: 'Real status, ETA and delay reason of this order',
    input_schema: { type: 'object', properties: {} } }];
  const messages = [{ role: 'user', content: question }];
  const call = async extra => {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: process.env.AI_MODEL || 'claude-haiku-5-5', max_tokens: 1024, tools, messages,
        system: 'Answer order support questions using only the tool result. Never invent a status, time or cause. Reply in two sentences.', ...extra })
    });
    if (!r.ok) throw new Error(`AI ${r.status}`);
    return r.json();
  };
  try {
    const first = await call({ tool_choice: { type: 'tool', name: 'get_order' } });
    const use = first.content.find(c => c.type === 'tool_use');
    messages.push({ role: 'assistant', content: first.content }, { role: 'user', content: [{ type: 'tool_result',
      tool_use_id: use.id, content: JSON.stringify({ status: order.status, etaMinutes: eta, delayReason: fallback.reason }) }] });
    const reply = (await call({ tool_choice: { type: 'none' } })).content.filter(c => c.type === 'text').map(c => c.text).join(' ');
    const wrong = ['PLACED', 'ACCEPTED', 'READY', 'PICKED.UP', 'DELIVERED', 'CANCELLED']
      .some(s => !new RegExp(s).test(order.status) && new RegExp(`\\b${s}\\b`, 'i').test(reply));
    return reply && !wrong ? { ...fallback, answer: reply, source: 'ai' } : fallback;
  } catch { return fallback; }
}
