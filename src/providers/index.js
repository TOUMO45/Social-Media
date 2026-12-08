import bluesky from './bluesky.js';
import mastodon from './mastodon.js';
import telegram from './telegram.js';
import x from './x.js';
import linkedin from './linkedin.js';
import { facebook, instagram } from './meta.js';

export const providers = { bluesky, mastodon, telegram, x, linkedin, facebook, instagram };

/** Planned networks that need platform review before they can be built against for real. */
export const planned = [
  { id: 'tiktok', name: 'TikTok', reason: 'Content Posting API audit required (posts are private until approved).' },
  { id: 'youtube', name: 'YouTube', reason: 'Google OAuth verification + upload quota.' },
  { id: 'pinterest', name: 'Pinterest', reason: 'Standard access review.' },
  { id: 'threads', name: 'Threads', reason: 'Meta permissions threads_content_publish.' },
  { id: 'gbp', name: 'Google Business Profile', reason: 'API access request.' },
];

export function publicInfo(p) {
  return { id: p.id, name: p.name, color: p.color, limit: p.limit, captionLimit: p.captionLimit || null, media: p.media,
    metricsSupported: p.metricsSupported, costNote: p.costNote || null, needsPublicUrl: !!p.needsPublicUrl,
    fields: p.fields.map(({ key, label, placeholder, secret, help }) => ({ key, label, placeholder, secret: !!secret, help })) };
}

/** Validate text+media for a network. Returns list of problems. */
export function validateFor(p, text, media, limitOverride) {
  const errs = [];
  const limit = media.length && p.captionLimit ? p.captionLimit : (limitOverride || p.limit);
  const n = p.countText(text);
  if (n > limit) errs.push(`${p.name}: ${n}/${limit} characters`);
  if (!text.trim() && !media.length) errs.push(`${p.name}: post is empty`);
  if (p.media.required && !media.length) errs.push(`${p.name}: needs at least one image`);
  if (media.length > p.media.max) errs.push(p.media.max ? `${p.name}: at most ${p.media.max} media` : `${p.name}: media not supported yet (text only)`);
  for (const m of media) {
    if (p.media.max && !p.media.types.includes(m.mime)) errs.push(`${p.name}: ${m.mime} not supported`);
    if (p.media.max && m.size > p.media.maxBytes) errs.push(`${p.name}: ${m.filename} is larger than ${Math.round(p.media.maxBytes / 1e6)} MB`);
  }
  return errs;
}
