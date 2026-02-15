/**
 * 從 HTML 字串中擷取 Open Graph meta 的 content 值。
 * 支援 property="og:title" / property='og:title' 與 content 雙/單引號。
 */
export function getOgContent(html: string, property: string): string | null {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // property 在前或 content 在前都可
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
    if (m?.[1]) return m[1].trim();
  }
  return null;
}

export function getOgTitle(html: string): string | null {
  return getOgContent(html, 'og:title');
}

export function getOgImage(html: string): string | null {
  return getOgContent(html, 'og:image');
}
