import mql from "@microlink/mql";

export interface QueueMessageBody {
  urlId: string;
  url: string;
}

export interface Env {
  BACKEND_URL: string;
  INTERNAL_SECRET: string;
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
          console.log("[OG] oembed result", { title, cover_photo_url });
        } else {
          console.log("[OG] Microlink", url);
          try {
            const result = await mql(url);
            const { status, data } = result;
            if (status !== "success" || !data) {
              console.warn(
                "[OG] Microlink status or data missing",
                status,
                urlId,
              );
              title = undefined;
              description = undefined;
              cover_photo_url = undefined;
              canonical_url = data?.url ?? undefined;
            } else {
              title = data.title ?? undefined;
              description = data.description ?? undefined;
              cover_photo_url =
                (data as { image?: { url?: string } }).image?.url ?? undefined;
              canonical_url = data.url ?? undefined;
            }
            console.log("[OG] Microlink result", {
              title,
              description,
              cover_photo_url,
              canonical_url,
            });
          } catch (mqlErr: unknown) {
            const statusCode =
              (mqlErr as { statusCode?: number })?.statusCode ??
              (mqlErr as { response?: { statusCode?: number } })?.response
                ?.statusCode;
            if (statusCode === 429) {
              console.warn(
                "[OG] Microlink rate limit (429), ack without retry",
                urlId,
              );
              await postOg(env, { id: urlId, og_status: "error" });
              message.ack();
              continue;
            }
            throw mqlErr;
          }
        }

        const og_status = title && cover_photo_url ? "done" : "error";
        console.log("[OG] result", urlId, {
          title,
          description,
          cover_photo_url,
          og_status,
        });

        const updateRes = await postOg(env, {
          id: urlId,
          canonical_url,
          title,
          description,
          cover_photo_url,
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
