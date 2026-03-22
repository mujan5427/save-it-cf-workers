/**
 * 網域黑名單：只要 URL 的 hostname 完全匹配其中一個值，就會被視為無效書籤。
 *
 * 與 save-it-backend/src/email/domain-blacklist.ts 保持一致。
 */
export const BLOCKED_URL_DOMAINS = new Set<string>(['t.co', 'pic.x.com']);
