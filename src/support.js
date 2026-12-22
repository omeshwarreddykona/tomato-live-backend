import { delayReason } from './logic.js';

const text = (o, eta) => `Order ${o._id} is ${o.status}. ` +
  (eta != null ? `Estimated arrival in ${eta} minutes. ` : '') +
  `Delay check: ${delayReason(o).replaceAll('_', ' ').toLowerCase()}.`;

// The model must call the tool; its reply is rejected if it names any other status
export async function answer(question, lookup) {
  const { order, eta } = await lookup();
  const fallback = { answer: text(order, eta), status: order.status, reason: delayReason(order), source: 'template' };
  if (!process.env.GROQ_API_KEY) return fallback;
  const tools = [{ type: 'function', function: { name: 'get_order',
    description: 'Real status, ETA and delay reason of this order',
    parameters: { type: 'object', properties: {} } } }];
  const messages = [
    { role: 'system', content: 'Answer order support questions using only the tool result. Never invent a status, time or cause. ' +
      'Reply in two sentences. State the current status using its exact word. ' +
      'Do not use the words placed, accepted, ready, picked up, delivered or cancelled unless it is the current status.' },
    { role: 'user', content: question }
  ];
  const call = async tool_choice => {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      body: JSON.stringify({ model: process.env.AI_MODEL || 'openai/gpt-oss-20b',
        max_completion_tokens: 1024, reasoning_effort: 'low', tools, tool_choice, messages })
    });
    if (!r.ok) throw new Error(`AI ${r.status}: ${await r.text()}`);
    return (await r.json()).choices[0].message;
  };
  try {
    const first = await call({ type: 'function', function: { name: 'get_order' } });
    const use = first.tool_calls[0];
    messages.push({ role: 'assistant', tool_calls: first.tool_calls },
      { role: 'tool', tool_call_id: use.id,
        content: JSON.stringify({ status: order.status, etaMinutes: eta, delayReason: fallback.reason }) });
    const reply = (await call('none')).content?.trim();
    const wrong = ['PLACED', 'ACCEPTED', 'READY', 'PICKED.UP', 'DELIVERED', 'CANCELLED']
      .some(s => !new RegExp(s).test(order.status) && new RegExp(`\\b${s}\\b`, 'i').test(reply));
    return reply && !wrong ? { ...fallback, answer: reply, source: 'ai' } : fallback;
  } catch (e) {
    console.warn('AI support fell back to template:', e.message);
    return fallback;
  }
} 