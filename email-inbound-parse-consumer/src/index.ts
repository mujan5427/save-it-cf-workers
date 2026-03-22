import type { ExportedHandler, MessageBatch } from "@cloudflare/workers-types";

export interface EmailInboundParseQueueMessage {
  original_url: string;
  creator_email: string;
}

export interface Env {
  BACKEND_URL: string;
  INTERNAL_SECRET: string;
}

export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    return new Response(
      JSON.stringify({
        ok: true,
        message: "Queue consumer only.",
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  },

  async queue(batch: MessageBatch, env: Env): Promise<void> {
    const base = env.BACKEND_URL.replace(/\/$/, "");
    const endpoint = `${base}/internal/bookmarks`;

    console.log("[InboundParse Consumer] queue", batch.messages);

    for (const message of batch.messages) {
      const body = message.body as EmailInboundParseQueueMessage | null;
      const original_url =
        typeof body?.original_url === "string" ? body.original_url.trim() : "";
      const creator_email =
        typeof body?.creator_email === "string"
          ? body.creator_email.trim()
          : "";

      if (!original_url || !creator_email) {
        console.warn("[InboundParse Consumer] invalid message", body);
        message.ack();
        continue;
      }

      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-internal-secret": env.INTERNAL_SECRET,
          },
          body: JSON.stringify({ original_url, creator_email }),
        });

        if (res.ok) {
          console.log(
            "[InboundParse Consumer] bookmark created",
            original_url.slice(0, 80),
          );
          message.ack();
          continue;
        }

        const text = await res.text().then((t) => t.slice(0, 500));
        console.error(
          "[InboundParse Consumer] API error",
          res.status,
          original_url.slice(0, 80),
          text,
        );

        if (res.status === 409) {
          message.ack();
          continue;
        }

        if (res.status >= 500) {
          message.retry();
        } else {
          message.ack();
        }
      } catch (err) {
        console.error(
          "[InboundParse Consumer] request error",
          original_url,
          err,
        );
        message.retry();
      }
    }
  },
} satisfies ExportedHandler<Env>;
