# IG 文案管理大师 - UI Demo

这是一个 Instagram/IG 客服私信与账号管理工作台的静态 UI Demo。

## 功能展示

- IG 风格收件箱与聊天界面
- 实时翻译展示
- 账号管理：业务账号 / 爬虫账号
- 多语言模拟客户对话
- 用户资料抽屉与客户标签
- 黑屋、待回复、已读、未读、标记等筛选

## 本地预览

当前版本已经加入官方 Instagram Messaging API 的后端骨架，需要使用 Node.js 启动。

```bash
cp .env.example .env
# 编辑 .env，填入 IG_VERIFY_TOKEN / IG_PAGE_ACCESS_TOKEN
npm start
```

然后访问：

```text
http://127.0.0.1:10200/
```

## Instagram 实时聊天接入

本项目使用 Meta 官方 Instagram Messaging API，而不是抓包/私有 API：

- `GET /webhook`：Meta Webhook 验证
- `POST /webhook`：接收 Instagram 私信实时事件
- `GET /api/events`：浏览器 SSE 实时推送
- `POST /api/messages/send`：通过 Graph API 发送文字/表情、图片 URL、多图 URL、视频 URL

需要准备：

1. Instagram Professional Account（Business/Creator）
2. 连接到 Facebook Page
3. Meta App 开通 Instagram Messaging 权限
4. Page Access Token / IG Messaging Token
5. Webhook 回调公网 HTTPS 地址，订阅 `messages`、`messaging_postbacks`、`messaging_seen`、`message_reactions` 等事件

注意：Meta 官方发送媒体通常要求可公网访问的媒体 URL；本地文件上传需要先上传到你的服务器/CDN，再把 URL 发给 Instagram。

服务器公网预览示例：

```text
http://203.9.150.242:10200/
```

## 文件结构

```text
.
├── index.html
├── assets/
│   └── instagram.png
└── README.md
```
