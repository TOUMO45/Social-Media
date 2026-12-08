import { request, ProviderError } from './http.js';

const DEFAULT = 'https://api.telegram.org';
const api = (c, method) => `${c.baseUrl || DEFAULT}/bot${c.botToken}/${method}`;
const unwrap = (r) => { if (!r.ok) throw new ProviderError(r.description || 'Telegram error'); return r.result; };

export default {
  id: 'telegram', name: 'Telegram', color: '#26a5e4',
  limit: 4096, captionLimit: 1024, countText: (s) => [...s].length,
  media: { max: 10, types: ['image/jpeg', 'image/png', 'image/webp'], maxBytes: 10_000_000, required: false },
  metricsSupported: false,
  fields: [
    { key: 'botToken', label: 'Bot token', secret: true, help: 'From @BotFather. Add the bot as an admin of your channel.' },
    { key: 'chatId', label: 'Channel', placeholder: '@yourchannel or -100…' },
  ],
  async connect(creds) {
    if (!creds.botToken || !creds.chatId) throw new ProviderError('Bot token and channel are required');
    const me = unwrap(await request(api(creds, 'getMe')));
    const chat = unwrap(await request(`${api(creds, 'getChat')}?chat_id=${encodeURIComponent(creds.chatId)}`));
    const count = unwrap(await request(`${api(creds, 'getChatMemberCount')}?chat_id=${encodeURIComponent(creds.chatId)}`));
    return { handle: chat.username ? `@${chat.username}` : String(chat.id), display_name: chat.title || chat.username, avatar: null,
      external_id: String(chat.id), followers: count, credentials: { ...creds, botUsername: me.username, chatUsername: chat.username || null } };
  },
  async publish({ creds, text, media }) {
    let msg;
    if (!media.length) {
      msg = unwrap(await request(api(creds, 'sendMessage'), { method: 'POST', json: { chat_id: creds.chatId, text } }));
    } else if (media.length === 1) {
      const fd = new FormData();
      fd.append('chat_id', creds.chatId); fd.append('caption', text);
      fd.append('photo', new Blob([media[0].bytes], { type: media[0].mime }), media[0].filename);
      msg = unwrap(await request(api(creds, 'sendPhoto'), { method: 'POST', body: fd, timeoutMs: 120000 }));
    } else {
      const fd = new FormData();
      fd.append('chat_id', creds.chatId);
      fd.append('media', JSON.stringify(media.map((m, i) => ({ type: 'photo', media: `attach://f${i}`, ...(i === 0 ? { caption: text } : {}) }))));
      media.forEach((m, i) => fd.append(`f${i}`, new Blob([m.bytes], { type: m.mime }), m.filename));
      msg = unwrap(await request(api(creds, 'sendMediaGroup'), { method: 'POST', body: fd, timeoutMs: 120000 }))[0];
    }
    const url = creds.chatUsername ? `https://t.me/${creds.chatUsername}/${msg.message_id}` : null;
    return { remote_id: String(msg.message_id), remote_url: url };
  },
  async metrics({ creds }) {
    // The Bot API does not expose per-message views; only subscriber count.
    const count = unwrap(await request(`${api(creds, 'getChatMemberCount')}?chat_id=${encodeURIComponent(creds.chatId)}`));
    return { posts: {}, followers: count };
  },
};
