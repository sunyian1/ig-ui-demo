import http from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

const ROOT = resolve(process.cwd());
const PORT = Number(process.env.PORT || loadEnv().PORT || 10200);
const env = { ...loadEnv(), ...process.env };
const GRAPH_VERSION = env.IG_GRAPH_VERSION || 'v21.0';
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;
const VERIFY_TOKEN = env.IG_VERIFY_TOKEN || '';
const PAGE_ACCESS_TOKEN = env.IG_PAGE_ACCESS_TOKEN || '';
const DEMO_EVENTS = String(env.IG_ENABLE_DEMO_EVENTS || '0') === '1';

const bus = new EventEmitter();
bus.setMaxListeners(200);

const conversations = new Map();
const messages = new Map();

function loadEnv() {
  const out = {};
  const file = join(process.cwd(), '.env');
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const [key, ...rest] = trimmed.split('=');
    out[key.trim()] = rest.join('=').trim().replace(/^['\"]|['\"]$/g, '');
  }
  return out;
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 25 * 1024 * 1024) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function normalizeMessage(raw, direction = 'in') {
  const senderId = raw.sender?.id || raw.senderId || 'unknown';
  const recipientId = raw.recipient?.id || raw.recipientId || 'business';
  const mid = raw.message?.mid || raw.mid || randomUUID();
  const text = raw.message?.text || raw.text || '';
  const attachments = raw.message?.attachments || raw.attachments || [];
  const reaction = raw.reaction || raw.message?.reaction || null;
  const timestamp = raw.timestamp || Date.now();
  const conversationId = direction === 'out' ? (raw.recipientId || raw.to || recipientId) : senderId;
  const normalized = {
    id: mid,
    conversationId,
    senderId,
    recipientId,
    direction,
    type: text ? 'text' : (attachments[0]?.type || (reaction ? 'reaction' : 'unknown')),
    text,
    attachments: attachments.map((a) => ({
      type: a.type || 'file',
      url: a.payload?.url || a.url || '',
      title: a.title || '',
    })),
    reaction,
    timestamp,
    raw,
  };
  upsertConversation(conversationId, normalized);
  const list = messages.get(conversationId) || [];
  if (!list.some((m) => m.id === normalized.id)) list.push(normalized);
  list.sort((a, b) => a.timestamp - b.timestamp);
  messages.set(conversationId, list.slice(-300));
  emit({ type: 'message', conversation: conversations.get(conversationId), message: normalized });
  return normalized;
}

function upsertConversation(id, message) {
  const old = conversations.get(id) || { id, username: id, displayName: id, unread: 0, updatedAt: 0 };
  conversations.set(id, {
    ...old,
    id,
    username: old.username || id,
    displayName: old.displayName || id,
    lastMessage: message.text || message.attachments?.map((a) => `[${a.type}]`).join(' ') || `[${message.type}]`,
    updatedAt: message.timestamp || Date.now(),
    unread: message.direction === 'in' ? (old.unread || 0) + 1 : old.unread || 0,
  });
}

function emit(event) {
  bus.emit('event', { ...event, serverTime: Date.now() });
}

async function sendInstagramMessage({ recipientId, text, attachments = [] }) {
  if (!PAGE_ACCESS_TOKEN || PAGE_ACCESS_TOKEN.includes('REPLACE_ME')) {
    const err = new Error('Missing IG_PAGE_ACCESS_TOKEN. Fill .env with a valid Meta access token.');
    err.code = 'MISSING_TOKEN';
    throw err;
  }
  if (!recipientId) throw new Error('recipientId is required');

  const payloads = [];
  if (text) payloads.push({ message: { text } });
  for (const item of attachments) {
    if (!item?.url) continue;
    const type = normalizeOutgoingAttachmentType(item.type);
    payloads.push({
      message: {
        attachment: {
          type,
          payload: { url: item.url },
        },
      },
    });
  }

  const results = [];
  for (const p of payloads) {
    const body = {
      recipient: { id: recipientId },
      messaging_type: 'RESPONSE',
      ...p,
    };
    const result = await graphPost('/me/messages', body);
    results.push(result);
  }
  return results;
}

function normalizeOutgoingAttachmentType(type = '') {
  const t = String(type).toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t.startsWith('video/')) return 'video';
  if (['image', 'video', 'audio', 'file'].includes(t)) return t;
  return 'file';
}

async function graphPost(path, payload) {
  const url = `${GRAPH_BASE}${path}?access_token=${encodeURIComponent(PAGE_ACCESS_TOKEN)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Graph API error ${res.status}`);
    err.status = res.status;
    err.graph = data;
    throw err;
  }
  return data;
}

function handleWebhookGet(url, res) {
  const mode = url.searchParams.get('hub.mode');
  const token = url.searchParams.get('hub.verify_token');
  const challenge = url.searchParams.get('hub.challenge');
  if (mode === 'subscribe' && token && token === VERIFY_TOKEN) {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(challenge || '');
    return;
  }
  json(res, 403, { ok: false, error: 'webhook verify failed' });
}

async function handleWebhookPost(req, res) {
  const body = await readBody(req);
  const payload = JSON.parse(body.toString('utf8') || '{}');
  const saved = [];
  for (const entry of payload.entry || []) {
    for (const event of entry.messaging || []) {
      if (event.message || event.reaction || event.read) {
        saved.push(normalizeMessage(event, event.message?.is_echo ? 'out' : 'in'));
      }
    }
  }
  json(res, 200, { ok: true, saved: saved.length });
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/status') {
    json(res, 200, {
      ok: true,
      graphVersion: GRAPH_VERSION,
      hasAccessToken: Boolean(PAGE_ACCESS_TOKEN && !PAGE_ACCESS_TOKEN.includes('REPLACE_ME')),
      hasVerifyToken: Boolean(VERIFY_TOKEN && !VERIFY_TOKEN.includes('change_me')),
      conversations: conversations.size,
      supported: ['text/emoji', 'image-url', 'multi-image-url', 'video-url', 'webhook-realtime-events'],
    });
    return true;
  }

  if (url.pathname === '/api/conversations') {
    const list = [...conversations.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    json(res, 200, { ok: true, conversations: list });
    return true;
  }

  if (url.pathname.startsWith('/api/conversations/') && url.pathname.endsWith('/messages')) {
    const id = decodeURIComponent(url.pathname.split('/')[3] || '');
    const c = conversations.get(id);
    if (c) conversations.set(id, { ...c, unread: 0 });
    json(res, 200, { ok: true, messages: messages.get(id) || [] });
    return true;
  }

  if (url.pathname === '/api/messages/send' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    try {
      const result = await sendInstagramMessage(body);
      const local = normalizeMessage({
        recipientId: body.recipientId,
        senderId: 'me',
        text: body.text,
        attachments: body.attachments,
        mid: result[0]?.message_id || randomUUID(),
      }, 'out');
      json(res, 200, { ok: true, result, message: local });
    } catch (e) {
      json(res, e.code === 'MISSING_TOKEN' ? 428 : 502, {
        ok: false,
        error: e.message,
        graph: e.graph,
      });
    }
    return true;
  }

  if (url.pathname === '/api/demo/incoming' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const msg = normalizeMessage({
      senderId: body.senderId || 'demo_ig_user',
      text: body.text || 'Hello from Instagram webhook 👋',
      attachments: body.attachments || [],
      mid: randomUUID(),
    }, 'in');
    json(res, 200, { ok: true, message: msg });
    return true;
  }

  if (url.pathname === '/api/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, time: Date.now() })}\n\n`);
    const onEvent = (event) => res.write(`event: ${event.type || 'event'}\ndata: ${JSON.stringify(event)}\n\n`);
    bus.on('event', onEvent);
    req.on('close', () => bus.off('event', onEvent));
    return true;
  }

  return false;
}

function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = normalize(join(ROOT, pathname));
  if (!file.startsWith(ROOT) || !existsSync(file)) {
    json(res, 404, { ok: false, error: 'not found' });
    return;
  }
  const type = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.json': 'application/json; charset=utf-8',
  }[extname(file)] || 'application/octet-stream';
  res.writeHead(200, { 'content-type': type });
  createReadStream(file).pipe(res);
}

if (DEMO_EVENTS) {
  normalizeMessage({ senderId: 'demo_ig_user', text: 'Hi, is this available? 😊', mid: 'demo-1' }, 'in');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/webhook' && req.method === 'GET') return handleWebhookGet(url, res);
    if (url.pathname === '/webhook' && req.method === 'POST') return await handleWebhookPost(req, res);
    if (url.pathname.startsWith('/api/')) {
      if (await handleApi(req, res, url)) return;
    }
    serveStatic(req, res, url);
  } catch (e) {
    json(res, 500, { ok: false, error: e.message });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`IG realtime workbench listening on http://0.0.0.0:${PORT}`);
});
