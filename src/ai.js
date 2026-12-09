import { config } from './config.js';
import { providers } from './providers/index.js';

/** Rewrites a caption for one network with Claude. Falls back to a deterministic trimmer when no key is set. */
export async function rewrite({ text, network, tone = 'keep the author voice' }) {
  const p = providers[network];
  if (!p) throw new Error('Unknown network');
  if (!config.anthropicKey) {
    return { source: 'rules', suggestions: [fallback(text, p)], note: 'Set ANTHROPIC_API_KEY to enable AI rewrites.' };
  }
  const system = `You adapt social media posts. Output JSON only: {"suggestions":["...","...","..."]}. Each suggestion must be at most ${p.limit} characters for ${p.name}, must keep every fact, link and mention from the original, and must not invent claims, numbers or hashtags unrelated to the content. Tone: ${tone}.`;
  const raw = await claude(system, `Network: ${p.name}\nOriginal post:\n${text}`, 1500);
  let suggestions;
  try { suggestions = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)).suggestions; } catch { suggestions = [raw.trim()]; }
  // Verify instead of trusting: drop anything over the limit.
  suggestions = suggestions.filter((s) => typeof s === 'string' && s.trim() && p.countText(s) <= p.limit).slice(0, 3);
  if (!suggestions.length) suggestions = [fallback(text, p)];
  return { source: 'claude', suggestions };
}

function fallback(text, p) {
  if (p.countText(text) <= p.limit) return text;
  const urls = text.match(/https?:\/\/\S+/g) || [];
  let body = text.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  const tail = urls.length ? ' ' + urls.join(' ') : '';
  while (body.length && p.countText(body + '…' + tail) > p.limit) body = body.slice(0, -1);
  return body.trimEnd() + '…' + tail;
}

/** One Claude Messages API call; returns the text. */
export async function claude(system, user, maxTokens = 2000, timeoutMs = 90000) {
  const res = await fetch(`${config.anthropicBaseUrl}/v1/messages`, {
    method: 'POST', signal: AbortSignal.timeout(timeoutMs),
    headers: { 'content-type': 'application/json', 'x-api-key': config.anthropicKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: config.anthropicModel, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
  });
  if (!res.ok) throw new Error(`AI request failed (${res.status})`);
  const data = await res.json();
  return data.content?.map((c) => c.text || '').join('') || '';
}
export const trimTo = fallback;
