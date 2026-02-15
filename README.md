# save-it-cf-workers

Cloudflare Worker：消費 Queue 中的書籤訊息，抓取 OG（og:title、og:image）後呼叫 save-it-backend 的 `POST /internal/bookmarks/og` 更新書籤 OG 資料。

## 架構

```
save-it-backend 建立書籤 → 推送到 Cloudflare Queue
    → 本 Worker 消費 Queue
    → 依 message 內 bookmarkId、url 抓取該 URL 的 HTML
    → 解析 og:title、og:image
    → POST /internal/bookmarks/og（帶 x-internal-secret）更新書籤
```

## 環境與設定

- **Queue**：與 save-it-backend 推送的 Queue 名稱一致。在 `wrangler.toml` 的 `[[queues.consumers]]` 裡設定 `queue = "你的 Queue 名稱"`。
- **BACKEND_URL**：save-it-backend API 基底 URL，例如 `https://your-api.example.com`。可在 `wrangler.toml` 的 `[vars]` 設定，或部署時覆寫。
- **INTERNAL_SECRET**：與 save-it-backend 的 `INTERNAL_SECRET` 一致，用於 `x-internal-secret` header。請用 secret 設定，勿寫入 wrangler.toml：
  ```bash
  npx wrangler secret put INTERNAL_SECRET
  ```

## 開發與部署

```bash
pnpm install
pnpm dev      # 本機開發（需 Queue 已存在且綁定）
pnpm deploy   # 部署到 Cloudflare
pnpm tail     # 即時看 Worker log
```

## Queue 訊息格式

Worker 預期每則 message body 為：

```json
{ "bookmarkId": "uuid", "url": "https://..." }
```

與 save-it-backend 推送的 payload 一致。
