import LinkifyIt from 'linkify-it';
import { BLOCKED_URL_EXTENSIONS } from './url-filters';
import { BLOCKED_URL_DOMAINS } from './domain-blacklist';

const linkify = new LinkifyIt();

function isProbablyWebPageUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;

  const hostname = url.hostname.toLowerCase();
  if (BLOCKED_URL_DOMAINS.has(hostname)) return false;

  const pathname = url.pathname.toLowerCase();
  const lastDotIndex = pathname.lastIndexOf('.');
  if (lastDotIndex === -1) {
    return true;
  }

  const ext = pathname.slice(lastDotIndex + 1);
  if (BLOCKED_URL_EXTENSIONS.has(ext)) return false;

  return true;
}

function normalizeForLinkify(s: unknown): string {
  let str: string;
  if (s == null) str = '';
  else if (typeof s === 'string') str = s;
  else str = String(s);
  return str.replace(/^\uFEFF/, '');
}

function normalizePathForCompare(url: URL): string {
  const path = url.pathname.replace(/\/+$/, '');
  return path || '/';
}

function getProtocolDomainPathKey(url: URL): string {
  const domain = url.hostname.toLowerCase();
  const path = normalizePathForCompare(url);
  return `${url.protocol}//${domain}${path}`;
}

function isUrlSubsetOf(urlA: string, urlB: string): boolean {
  try {
    const a = new URL(urlA);
    const b = new URL(urlB);
    if (a.protocol !== b.protocol) return false;
    if (a.hostname.toLowerCase() !== b.hostname.toLowerCase()) return false;
    const pathA = normalizePathForCompare(a);
    const pathB = normalizePathForCompare(b);
    if (pathA === pathB) return false;
    return pathB.startsWith(pathA) && pathB[pathA.length] === '/';
  } catch {
    return false;
  }
}

export function extractUrlsFromTextAndHtml(text: string, html: string): string[] {
  const fromText = linkify.match(normalizeForLinkify(text)) ?? [];
  const fromHtml = linkify.match(normalizeForLinkify(html)) ?? [];
  const seen = new Set<string>();
  let urls: string[] = [];
  for (const m of [...fromText, ...fromHtml]) {
    const u = m.url;
    if (!seen.has(u) && isProbablyWebPageUrl(u)) {
      seen.add(u);
      urls.push(u);
    }
  }

  urls = urls.filter((u) => !urls.some((v) => v !== u && isUrlSubsetOf(u, v)));

  const keyToUrls = new Map<string, string[]>();
  for (const u of urls) {
    try {
      const url = new URL(u);
      const key = getProtocolDomainPathKey(url);
      const list = keyToUrls.get(key) ?? [];
      list.push(u);
      keyToUrls.set(key, list);
    } catch {
      const key = `_raw:${u}`;
      keyToUrls.set(key, [u]);
    }
  }
  const keyToChosen = new Map<string, string>();
  for (const [key, list] of keyToUrls) {
    if (key.startsWith('_raw:')) {
      keyToChosen.set(key, list[0]);
      continue;
    }
    const canonical = list.find((u) => {
      try {
        const url = new URL(u);
        return url.search === '' && url.hash === '';
      } catch {
        return false;
      }
    });
    keyToChosen.set(key, canonical ?? list[0]);
  }
  const seenKeys = new Set<string>();
  const result: string[] = [];
  for (const u of urls) {
    try {
      const url = new URL(u);
      const key = getProtocolDomainPathKey(url);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        result.push(keyToChosen.get(key)!);
      }
    } catch {
      const key = `_raw:${u}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        result.push(u);
      }
    }
  }
  return result;
}
