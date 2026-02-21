import {
  getCanonicalUrl,
  getOgDescription,
  getOgImage,
  getOgTitle,
} from "./og";

export interface QueueMessageBody {
  urlId: string;
  url: string;
}

export interface Env {
  BACKEND_URL: string;
  INTERNAL_SECRET: string;
}

function isGoogleUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.includes("google.") || host.endsWith("goo.gl");
  } catch {
    return false;
  }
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

function isFacebookUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      host === "facebook.com" ||
      host === "www.facebook.com" ||
      host === "fb.com" ||
      host === "www.fb.com" ||
      host === "fb.watch"
    );
  } catch {
    return false;
  }
}

function isMetaCrawlerUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      host === "facebook.com" ||
      host === "www.facebook.com" ||
      host === "fb.com" ||
      host === "www.fb.com" ||
      host === "fb.watch" ||
      host === "instagram.com" ||
      host === "www.instagram.com" ||
      host === "threads.net" ||
      host === "www.threads.net" ||
      host === "threads.com" ||
      host === "www.threads.com"
    );
  } catch {
    return false;
  }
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
        // 認領：僅當 backend 將 og_status 從 pending 改為 processing 時才繼續，避免多 worker 重複處理同一筆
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
          console.error("[OG] claim failed", urlId, claimRes.status, errText.slice(0, 200));
          throw new Error(`POST /internal/urls/og/claim failed: ${claimRes.status}`);
        }
        const claimJson = (await claimRes.json()) as { claimed?: boolean };
        if (!claimJson.claimed) {
          console.log("[OG] not claimed, skip (already processing or done)", urlId);
          message.ack();
          continue;
        }

        if (isFacebookUrl(url) || isGoogleUrl(url)) {
          console.log("[OG] delegating to /crawler/meta", urlId, url);
          const crawlerRes = await fetch(
            `${env.BACKEND_URL.replace(/\/$/, "")}/crawler/meta`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-internal-secret": env.INTERNAL_SECRET,
              },
              body: JSON.stringify({
                id: urlId,
                url,
              }),
            },
          );
          if (!crawlerRes.ok) {
            const errText = await crawlerRes.text();
            console.error(
              "[OG] /crawler/meta failed",
              urlId,
              crawlerRes.status,
              errText.slice(0, 200),
            );
            throw new Error(
              `POST /crawler/meta failed: ${crawlerRes.status} ${errText.slice(
                0,
                200,
              )}`,
            );
          }
          console.log("[OG] /crawler/meta done", urlId);
          message.ack();
          continue;
        }

        const userAgent = isMetaCrawlerUrl(url)
          ? "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"
          : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36";
        console.log("[OG] userAgent", userAgent);
        const fetchOpts = {
          headers: {
            "User-Agent": userAgent,
            "accept-language": "zh-TW,zh;q=0.9",
            accept: "text/html",
          },
        };

        let title: string | undefined;
        let cover_photo_url: string | undefined;
        let html: string | undefined;

        if (isYouTubeUrl(url)) {
          const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`;
          console.log("[OG] YouTube, fetching oembed", oembedUrl);
          const oembedRes = await fetch(oembedUrl, fetchOpts);
          if (!oembedRes.ok) {
            throw new Error(`YouTube oembed failed: ${oembedRes.status}`);
          }
          const oembed = (await oembedRes.json()) as {
            title?: string;
            thumbnail_url?: string;
          };
          title = oembed.title ?? undefined;
          cover_photo_url = oembed.thumbnail_url ?? undefined;
          console.log("[OG] oembed result", { title, cover_photo_url });
        } else {
          let res = await fetch(url, fetchOpts);
          console.log("[OG] fetch", res.status, res.url || url);
          if (!res.ok) {
            throw new Error(`fetch ${url} failed: ${res.status}`);
          }
          if (isFacebookUrl(url) && res.url) {
            try {
              const finalUrl = new URL(res.url);
              const nextVal = finalUrl.searchParams.get("next");
              if (nextVal) {
                const nextUrl = decodeURIComponent(nextVal);
                console.log("[OG] Facebook next redirect, fetching", nextUrl);
                const nextRes = await fetch(nextUrl, fetchOpts);
                if (nextRes.ok) {
                  res = nextRes;
                  console.log("[OG] Facebook next redirect fetched", nextUrl);
                }
              }
            } catch {
              /* ignore next redirect parse/fetch errors */
              console.warn(
                "[OG] Facebook next redirect parse/fetch errors",
                res.url,
              );
            }
          }
          html = await res.text();
          console.log("[OG] html length", html.length);
          const metaTags = html.match(/<meta[^>]*>/gi) ?? [];
          console.log("[OG] meta elements", metaTags);

          let canonical: string | null = null;
          try {
            const raw = getCanonicalUrl(html);
            const invalidHref =
              !raw || /undefined|null/i.test(raw) || /\/login\//i.test(raw);
            if (!invalidHref) {
              const resolved = new URL(raw, url).href;
              const resolvedInvalid = /\/undefined|\/null|\/login\//i.test(
                resolved,
              );
              if (!resolvedInvalid) {
                canonical = resolved;
              }
            }
            console.log("[OG] valid canonical", canonical);
          } catch {
            /* invalid canonical, skip */
            console.warn("[OG] invalid canonical", canonical);
          }
          if (canonical && canonical !== url) {
            console.log("[OG] canonical differs, fetching", canonical);
            const canonRes = await fetch(canonical, fetchOpts);
            if (canonRes.ok) {
              html = await canonRes.text();
            } else {
              console.warn("[OG] canonical fetch failed", canonRes.status);
            }
          }

          title = getOgTitle(html) ?? undefined;
          cover_photo_url = getOgImage(html) ?? undefined;
        }

        let description: string | undefined;
        if (html !== undefined) {
          const desc = getOgDescription(html);
          if (desc) description = desc;
        }
        let canonical_url: string | undefined;
        if (typeof html === "string") {
          const canon = getCanonicalUrl(html);
          if (canon) {
            try {
              canonical_url = new URL(canon, url).href;
            } catch {
              /* ignore */
            }
          }
        }

        const og_status = title && cover_photo_url ? "done" : "error";
        console.log("[OG] result", urlId, {
          title,
          description,
          cover_photo_url,
          og_status,
        });

        const updateRes = await fetch(
          `${env.BACKEND_URL.replace(/\/$/, "")}/internal/urls/og`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-internal-secret": env.INTERNAL_SECRET,
            },
            body: JSON.stringify({
              id: urlId,
              canonical_url,
              title,
              description,
              cover_photo_url,
              og_status,
            }),
          },
        );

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
          await fetch(
            `${env.BACKEND_URL.replace(/\/$/, "")}/internal/urls/og`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-internal-secret": env.INTERNAL_SECRET,
              },
              body: JSON.stringify({
                id: urlId,
                og_status: "error",
              }),
            },
          );
        } catch (updateErr) {
          console.error("[OG] failed to report error status", updateErr);
        }
        message.retry();
      }
    }
  },
} satisfies ExportedHandler<Env>;
