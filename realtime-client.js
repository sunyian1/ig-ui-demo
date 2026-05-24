// Official Instagram Messaging API realtime adapter for the UI.
// It uses the local Node backend (server.js), which receives Meta webhooks and sends Graph API messages.
(function () {
  const api = {
    status: async () => fetch('/api/status').then((r) => r.json()),
    conversations: async () => fetch('/api/conversations').then((r) => r.json()),
    messages: async (id) => fetch(`/api/conversations/${encodeURIComponent(id)}/messages`).then((r) => r.json()),
    send: async (payload) => fetch('/api/messages/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).then(async (r) => ({ status: r.status, body: await r.json() })),
    demoIncoming: async (payload) => fetch('/api/demo/incoming', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).then((r) => r.json()),
  };

  function installRealtimeStatusBadge() {
    const brand = document.querySelector('.brand');
    if (!brand || document.getElementById('igRealtimeBadge')) return;
    const badge = document.createElement('span');
    badge.id = 'igRealtimeBadge';
    badge.textContent = 'API 检测中';
    badge.style.cssText = 'margin-left:8px;font-size:11px;padding:3px 7px;border-radius:999px;background:#fff3cd;color:#8a6100;border:1px solid #ffe08a;white-space:nowrap';
    brand.appendChild(badge);
    api.status().then((s) => {
      badge.textContent = s.hasAccessToken ? 'Instagram API 已连接' : '待配置 Instagram API';
      badge.style.background = s.hasAccessToken ? '#e8fff3' : '#fff3cd';
      badge.style.color = s.hasAccessToken ? '#067647' : '#8a6100';
      badge.title = '后端支持：文字/表情、图片URL、多图URL、视频URL、Webhook 实时事件';
    }).catch(() => {
      badge.textContent = 'API 未启动';
      badge.style.background = '#fee2e2';
      badge.style.color = '#991b1b';
    });
  }

  function appendAttachmentControls() {
    const composer = document.querySelector('.composer');
    if (!composer || document.getElementById('igMediaUrlInput')) return;
    const input = document.createElement('input');
    input.id = 'igMediaUrlInput';
    input.placeholder = '图片/视频URL，多个用逗号分隔';
    input.style.cssText = 'min-width:180px;flex:0.8;border:0;background:transparent;outline:0;font-size:12px;color:#475467';
    composer.insertBefore(input, document.getElementById('micBtn'));

    const demo = document.createElement('button');
    demo.id = 'igDemoWebhookBtn';
    demo.type = 'button';
    demo.textContent = 'Webhook测试';
    demo.style.cssText = 'width:auto;padding:0 9px;font-size:12px;color:#2f7df6;font-weight:800';
    composer.appendChild(demo);
    demo.onclick = async () => {
      const text = 'Webhook 收到一条真实格式测试消息 😊';
      await api.demoIncoming({ senderId: 'demo_ig_user', text });
      if (window.toast) window.toast('已注入一条 Webhook 测试消息');
    };
  }

  function parseMediaUrls() {
    const input = document.getElementById('igMediaUrlInput');
    const value = (input && input.value || '').trim();
    if (!value) return [];
    return value.split(',').map((u) => u.trim()).filter(Boolean).map((url) => {
      const clean = url.split('?')[0].toLowerCase();
      const type = /\.(mp4|mov|webm|m4v)$/.test(clean) ? 'video' : /\.(mp3|ogg|wav|m4a)$/.test(clean) ? 'audio' : 'image';
      return { type, url };
    });
  }

  function activeRecipientId() {
    try {
      if (typeof activeConv === 'function') {
        const c = activeConv();
        return c.realRecipientId || c.senderId || c.sub || c.id;
      }
    } catch {}
    return 'demo_ig_user';
  }

  async function sendRealtimeMessage(text) {
    const attachments = parseMediaUrls();
    const recipientId = activeRecipientId();
    const res = await api.send({ recipientId, text, attachments });
    if (!res.body.ok) {
      const msg = res.status === 428
        ? '尚未配置 IG_PAGE_ACCESS_TOKEN：本地只更新界面，填好 .env 后会发送到 Instagram'
        : `Instagram 发送失败：${res.body.error || res.status}`;
      if (window.toast) window.toast(msg);
      return false;
    }
    const mediaInput = document.getElementById('igMediaUrlInput');
    if (mediaInput) mediaInput.value = '';
    if (window.toast) window.toast('已通过 Instagram API 发送');
    return true;
  }

  function installEventStream() {
    if (!window.EventSource || window.__igRealtimeSource) return;
    const source = new EventSource('/api/events');
    window.__igRealtimeSource = source;
    source.addEventListener('message', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.message && typeof convsForAccount === 'function') {
          const list = convsForAccount(activeAccount);
          let c = list.find((x) => x.id === data.message.conversationId || x.sub === data.message.conversationId);
          if (!c) {
            c = {
              id: data.message.conversationId,
              accountId: activeAccount,
              name: data.message.conversationId,
              sub: data.message.conversationId,
              avatar: 'blue',
              preview: '',
              time: '刚刚',
              unread: 0,
              status: 'pending',
              marked: false,
              blocked: false,
              region: 'Instagram',
              spent: '$0',
              tags: ['Instagram', '实时'],
              note: '来自 Instagram Webhook 的实时对话',
              profile: { realName: data.message.conversationId, age: '-', address: '-', hasInvestment: false, interests: '-', sourceNote: 'Instagram Messaging API Webhook', posts: 0, followers: 0, following: 0 },
              messages: [],
            };
            list.unshift(c);
          }
          c.messages.push({
            time: new Date(data.message.timestamp).toLocaleString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
            from: data.message.direction === 'out' ? 'out' : 'in',
            text: data.message.text || data.message.attachments.map((a) => `[${a.type}] ${a.url}`).join('\n'),
            cn: '',
            receipt: data.message.direction === 'out' ? 'delivered' : undefined,
          });
          c.preview = data.message.text || '[媒体消息]';
          c.time = '刚刚';
          if (typeof renderAll === 'function') renderAll();
        }
      } catch {}
    });
  }

  const oldSend = window.sendMessage;
  window.sendMessage = async function () {
    const input = document.getElementById('messageInput');
    const text = (input && input.value || '').trim();
    const attachments = parseMediaUrls();
    if (!text && attachments.length === 0) return;
    await sendRealtimeMessage(text);
    if (typeof oldSend === 'function' && text) oldSend();
    else if (input) input.value = '';
  };

  window.instagramRealtime = { api, sendRealtimeMessage };

  window.addEventListener('DOMContentLoaded', () => {
    installRealtimeStatusBadge();
    appendAttachmentControls();
    installEventStream();
  });
})();
