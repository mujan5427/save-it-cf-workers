export interface QueueMessageBody {
  urlId: string;
  url: string;
}

import { decodeHTML } from "entities";

export interface Env {
  BACKEND_URL: string;
  INTERNAL_SECRET: string;
}

// const MICROLINK_API = "https://api.microlink.io";

interface ScrapeResultData {
  lang?: string | null;
  title?: string | null;
  description?: string | null;
  url?: string | null;
  publisher?: string | null;
  image?: { url?: string | null } | null;
}

interface TwitterOEmbedResponse {
  url?: string;
  author_name?: string;
  author_url?: string;
  html?: string;
  width?: number;
  height?: number | null;
  type?: string;
  cache_age?: string;
  provider_name?: string;
  provider_url?: string;
  version?: string;
}

function htmlToPlainText(html: string): string {
  const withoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, " ");
  const withoutTags = withoutScripts.replace(/<[^>]+>/g, " ");
  const decoded = decodeHTML(withoutTags);
  return decoded.replace(/\s+/g, " ").trim();
}

function isYouTubeUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.hostname === "youtube.com" ||
      u.hostname === "www.youtube.com" ||
      u.hostname === "youtu.be"
    );
  } catch {
    return false;
  }
}

function isTwitterOrXUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    return (
      h === "twitter.com" ||
      h === "www.twitter.com" ||
      h === "x.com" ||
      h === "www.x.com"
    );
  } catch {
    return false;
  }
}

function isGoogleMapsUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    return (
      h === "maps.app.goo.gl" ||
      (h.endsWith("google.com") && u.pathname.startsWith("/maps"))
    );
  } catch {
    return false;
  }
}

function isThreadsUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    return h === "threads.net" || h === "www.threads.com";
  } catch {
    return false;
  }
}

function isInstagramUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    return h === "instagram.com" || h === "www.instagram.com";
  } catch {
    return false;
  }
}

function isFacebookUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    return (
      h === "facebook.com" ||
      h === "www.facebook.com" ||
      h === "fb.com" ||
      h === "www.fb.com" ||
      h === "m.facebook.com" ||
      h === "mbasic.facebook.com"
    );
  } catch {
    return false;
  }
}

/** 從 canonical_url 的 query string 取 key "q"，URL decode 後作為 title（用於 Google Maps）。 */
function titleFromCanonicalQueryQ(canonicalUrl: string): string | undefined {
  try {
    const u = new URL(canonicalUrl);
    const q = u.searchParams.get("q");
    if (q == null || q === "") return undefined;
    return decodeURIComponent(q);
  } catch {
    return undefined;
  }
}

/** YouTube canonical_url：僅保留 query 的 v 參數，其餘刪除 */
function youtubeCanonicalUrl(url: string): string {
  try {
    const u = new URL(url);
    const v = u.searchParams.get("v");
    if (v !== null && v !== "") {
      u.search = "";
      u.searchParams.set("v", v);
      return u.toString();
    }
    return u.origin + u.pathname;
  } catch {
    return url;
  }
}

function postOg(
  env: Env,
  payload: {
    id: string;
    canonical_url?: string;
    title?: string;
    description?: string;
    cover_photo_url?: string;
    thumbnail_url?: string;
    publisher?: string;
    og_status: string;
  },
): Promise<Response> {
  const base = env.BACKEND_URL.replace(/\/$/, "");
  return fetch(`${base}/internal/urls/og`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-internal-secret": env.INTERNAL_SECRET,
    },
    body: JSON.stringify(payload),
  });
}

/** GET /internal/download-image?url=... → { key: string }. Returns key or undefined on failure. */
async function getR2KeyFromDownloadImage(
  env: Env,
  imageUrl: string,
): Promise<string | undefined> {
  const base = env.BACKEND_URL.replace(/\/$/, "");
  const decodedUrl = decodeHTML(imageUrl);
  const url = `${base}/internal/download-image?url=${encodeURIComponent(decodedUrl)}`;
  const res = await fetch(url, {
    headers: { "x-internal-secret": env.INTERNAL_SECRET },
  });
  if (!res.ok) {
    console.warn(
      "[OG] download-image failed",
      res.status,
      await res.text().then((t) => t.slice(0, 200)),
    );
    return undefined;
  }
  const json = (await res.json()) as { key?: string };
  return json.key ?? undefined;
}

export default {
  async fetch(
    _request: Request,
    _env: Env,
    _ctx: ExecutionContext,
  ): Promise<Response> {
    return new Response(
      JSON.stringify({
        ok: true,
        message: "Queue consumer only; send messages to the queue.",
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  },

  async queue(
    batch: MessageBatch,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    for (const message of batch.messages) {
      const body = message.body as QueueMessageBody;
      const { urlId, url } = body;

      if (!urlId || !url) {
        console.warn("[OG] invalid message, missing urlId or url", body);
        message.ack();
        continue;
      }

      console.log("[OG] processing", urlId, url);
      try {
        const claimRes = await fetch(
          `${env.BACKEND_URL.replace(/\/$/, "")}/internal/urls/og/claim`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-internal-secret": env.INTERNAL_SECRET,
            },
            body: JSON.stringify({ id: urlId }),
          },
        );
        if (!claimRes.ok) {
          const errText = await claimRes.text();
          console.error(
            "[OG] claim failed",
            urlId,
            claimRes.status,
            errText.slice(0, 200),
          );
          if (claimRes.status >= 500) {
            try {
              await postOg(env, { id: urlId, og_status: "error" });
            } catch (e) {
              console.error("[OG] failed to report error after claim 5xx", e);
            }
            message.ack();
            continue;
          }
          throw new Error(
            `POST /internal/urls/og/claim failed: ${claimRes.status}`,
          );
        }
        const claimJson = (await claimRes.json()) as { claimed?: boolean };
        if (!claimJson.claimed) {
          console.log(
            "[OG] not claimed, skip (already processing or done)",
            urlId,
          );
          message.ack();
          continue;
        }

        let title: string | undefined;
        let description: string | undefined;
        let cover_photo_url: string | undefined;
        let canonical_url: string | undefined;
        let publisher: string | undefined;

        if (isYouTubeUrl(url)) {
          const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`;
          console.log("[OG] YouTube, fetching oembed", oembedUrl);
          const oembedRes = await fetch(oembedUrl);
          if (!oembedRes.ok) {
            throw new Error(`YouTube oembed failed: ${oembedRes.status}`);
          }
          const oembed = (await oembedRes.json()) as {
            title?: string;
            thumbnail_url?: string;
          };
          title = oembed.title ?? undefined;
          cover_photo_url = oembed.thumbnail_url ?? undefined;
          canonical_url = youtubeCanonicalUrl(url);
          publisher = "youtube";
          console.log("[OG] oembed result", {
            title,
            cover_photo_url,
            publisher,
          });
        } else if (isTwitterOrXUrl(url)) {
          const oembedUrl =
            "https://publish.twitter.com/oembed?url=" +
            encodeURIComponent(url);
          console.log("[OG] Twitter/X, fetching oembed", oembedUrl);
          const oembedRes = await fetch(oembedUrl);
          if (!oembedRes.ok) {
            throw new Error(`Twitter oembed failed: ${oembedRes.status}`);
          }
          const oembed = (await oembedRes.json()) as TwitterOEmbedResponse;
          title = oembed.author_name ?? undefined;
          canonical_url = oembed.url ?? undefined;
          publisher = oembed.provider_name ?? undefined;
          if (oembed.html) {
            const text = htmlToPlainText(oembed.html);
            description = text || undefined;
          } else {
            description = undefined;
          }
          cover_photo_url = undefined;
          console.log("[OG] Twitter/X oembed result", {
            title,
            description,
            canonical_url,
            publisher,
          });
        } else {
          const base = env.BACKEND_URL.replace(/\/$/, "");
          const scrapeUrl = `${base}/internal/scrape?url=${encodeURIComponent(url)}`;

          console.log("[OG] Scraper", scrapeUrl);
          const scrapeRes = await fetch(scrapeUrl, {
            headers: { "x-internal-secret": env.INTERNAL_SECRET },
          });
          if (scrapeRes.status === 429) {
            console.warn(
              "[OG] Scraper rate limit (429), ack without retry",
              urlId,
            );
            await postOg(env, { id: urlId, og_status: "error" });
            message.ack();
            continue;
          }
          if (!scrapeRes.ok) {
            throw new Error(`Scraper failed: ${scrapeRes.status}`);
          }
          const scrapeJson = (await scrapeRes.json()) as {
            status: string;
            statusCode?: number;
            data?: ScrapeResultData;
          };
          const data = scrapeJson.data;
          if (!data || scrapeJson.status !== "success") {
            console.warn(
              "[OG] Scraper status or data missing",
              scrapeJson.status,
              urlId,
            );
            title = undefined;
            description = undefined;
            cover_photo_url = undefined;
            canonical_url = data?.url ?? undefined;
            publisher = undefined;
          } else {
            title = data.title ?? undefined;
            description = data.description ?? undefined;
            cover_photo_url = data.image?.url ?? undefined;
            canonical_url = data.url ?? undefined;
            publisher = data.publisher ?? undefined;
          }
          console.log("[OG] Scraper result", {
            title,
            description,
            cover_photo_url,
            canonical_url,
            publisher,
          });
        }

        if (isGoogleMapsUrl(url) && canonical_url) {
          const qTitle = titleFromCanonicalQueryQ(canonical_url);
          if (qTitle) {
            title = qTitle;
            console.log("[OG] Google Maps title from q", title);
          }
        }

        let thumbnail_url: string | undefined;
        if (
          (isThreadsUrl(url) || isInstagramUrl(url) || isFacebookUrl(url)) &&
          cover_photo_url
        ) {
          console.log(
            "[OG] Threads/IG/Facebook URL, downloading cover image to R2",
            cover_photo_url,
          );
          const key = await getR2KeyFromDownloadImage(env, cover_photo_url);
          if (key) {
            thumbnail_url = key;
            console.log("[OG] R2 key for thumbnail", key);
          }
        }

        const og_status =
          isThreadsUrl(url) || isInstagramUrl(url) || isFacebookUrl(url)
            ? title && cover_photo_url && thumbnail_url
              ? "done"
              : "error"
            : title && cover_photo_url
              ? "done"
              : "error";
        console.log("[OG] result", urlId, {
          title,
          description,
          cover_photo_url,
          thumbnail_url,
          publisher,
          og_status,
        });

        const updateRes = await postOg(env, {
          id: urlId,
          canonical_url,
          title,
          description,
          cover_photo_url,
          thumbnail_url,
          publisher,
          og_status,
        });

        if (!updateRes.ok) {
          if (updateRes.status === 409) {
            console.log("[OG] url already processed (409), ack", urlId);
            message.ack();
            continue;
          }
          const errText = await updateRes.text();
          console.error(
            "[OG] backend update failed",
            urlId,
            updateRes.status,
            errText.slice(0, 200),
          );
          throw new Error(
            `POST /internal/urls/og failed: ${updateRes.status} ${errText.slice(0, 200)}`,
          );
        }

        console.log("[OG] done", urlId);
        message.ack();
      } catch (err) {
        console.error("[OG] failed", urlId, url, err);
        try {
          await postOg(env, { id: urlId, og_status: "error" });
        } catch (updateErr) {
          console.error("[OG] failed to report error status", updateErr);
        }
        message.retry();
      }
    }
  },
} satisfies ExportedHandler<Env>;
