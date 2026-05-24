import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const PORT = 19073;
const child = spawn(process.execPath, ['server.js'], {
  cwd: new URL('..', import.meta.url).pathname,
  env: {
    ...process.env,
    PORT: String(PORT),
    IG_ENABLE_DEMO_EVENTS: '1',
    IG_VERIFY_TOKEN: 'test_verify',
    IG_PAGE_ACCESS_TOKEN: 'EAAB_REPLACE_ME',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
child.stdout.on('data', (d) => { output += d.toString(); });
child.stderr.on('data', (d) => { output += d.toString(); });

async function waitForServer() {
  const started = Date.now();
  while (Date.now() - started < 5000) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/status`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server not ready: ' + output);
}

try {
  await waitForServer();

  const status = await (await fetch(`http://127.0.0.1:${PORT}/api/status`)).json();
  assert.equal(status.ok, true);
  assert.equal(status.hasAccessToken, false);
  assert.ok(status.supported.includes('multi-image-url'));

  const verify = await fetch(`http://127.0.0.1:${PORT}/webhook?hub.mode=subscribe&hub.verify_token=test_verify&hub.challenge=abc123`);
  assert.equal(await verify.text(), 'abc123');

  const payload = {
    object: 'instagram',
    entry: [{
      id: '17841400000000000',
      time: Date.now(),
      messaging: [{
        sender: { id: 'ig_user_1' },
        recipient: { id: 'ig_business_1' },
        timestamp: Date.now(),
        message: {
          mid: 'm_1',
          text: 'hello 😊',
          attachments: [{ type: 'image', payload: { url: 'https://example.com/a.jpg' } }],
        },
      }],
    }],
  };
  const wh = await fetch(`http://127.0.0.1:${PORT}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(wh.status, 200);
  assert.equal((await wh.json()).saved, 1);

  const convs = await (await fetch(`http://127.0.0.1:${PORT}/api/conversations`)).json();
  assert.equal(convs.ok, true);
  assert.ok(convs.conversations.some((c) => c.id === 'ig_user_1'));

  const msgs = await (await fetch(`http://127.0.0.1:${PORT}/api/conversations/ig_user_1/messages`)).json();
  assert.equal(msgs.messages[0].text, 'hello 😊');
  assert.equal(msgs.messages[0].attachments[0].type, 'image');

  const send = await fetch(`http://127.0.0.1:${PORT}/api/messages/send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recipientId: 'ig_user_1', text: 'reply', attachments: [{ type: 'image', url: 'https://example.com/a.jpg' }, { type: 'video', url: 'https://example.com/v.mp4' }] }),
  });
  assert.equal(send.status, 428);
  const sendBody = await send.json();
  assert.match(sendBody.error, /IG_PAGE_ACCESS_TOKEN/);

  console.log('instagram-api.test.js OK');
} finally {
  child.kill('SIGTERM');
  await Promise.race([once(child, 'exit'), new Promise((r) => setTimeout(r, 1000))]);
}
