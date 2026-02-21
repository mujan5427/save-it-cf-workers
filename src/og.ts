/**
 * 解碼 HTML 實體（content 屬性常被 encode）。
 * 例如 &#x4ee5; → 以、&quot; → "、&amp; → &
 */
function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec) =>
      String.fromCodePoint(parseInt(dec, 10)),
    )
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * 從 HTML 字串中擷取 Open Graph meta 的 content 值。
 * 支援 property="og:title" / property='og:title' 與 content 雙/單引號。
 * 回傳前會解碼 HTML 實體（如 &#x...;、&quot;、&amp;）。
 */
export function getOgContent(html: string, property: string): string | null {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(
      `property=["']${escaped}["'][^>]+content=["']([^"']*)["']`,
      'i',
    ),
    new RegExp(
      `content=["']([^"']*)["'][^>]+property=["']${escaped}["']`,
      'i',
    ),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]) {
      return decodeHtmlEntities(m[1].trim());
    }
  }
  return null;
}

export function getOgTitle(html: string): string | null {
  return getOgContent(html, 'og:title');
}

export function getOgImage(html: string): string | null {
  return getOgContent(html, 'og:image');
}

export function getOgDescription(html: string): string | null {
  const og = getOgContent(html, 'og:description');
  if (og) return og;
  const m = html.match(
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i,
  );
  if (m?.[1]) return decodeHtmlEntities(m[1].trim());
  const m2 = html.match(
    /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i,
  );
  if (m2?.[1]) return decodeHtmlEntities(m2[1].trim());
  return null;
}

/**
 * 從 HTML 中擷取 <link rel="canonical" href="..."> 的 href。
 * 支援 rel="canonical" / rel='canonical' 與 href 雙/單引號。
 */
export function getCanonicalUrl(html: string): string | null {
  const patterns = [
    /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']*)["']/i,
    /<link[^>]+href=["']([^"']*)["'][^>]+rel=["']canonical["']/i,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]) {
      const url = decodeHtmlEntities(m[1].trim());
      return url || null;
    }
  }
  return null;
}
