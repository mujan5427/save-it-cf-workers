import type { ExportedHandler, Message, MessageBatch } from "@cloudflare/workers-types";

export interface EmailInboundParseQueueMessage {
  original_url: string;
  creator_email: string;
  subject: string;
}

export interface Env {
  BACKEND_URL: string;
  INTERNAL_SECRET: string;
}

async function settleAfterInboundApi(
  res: Response,
  message: Message,
  logRef: string,
  okLog: string,
): Promise<void> {
  if (res.ok) {
    console.log(okLog, logRef);
    message.ack();
    return;
  }

  const text = await res.text().then((t) => t.slice(0, 500));
  console.error("[InboundParse Consumer] API error", res.status, logRef, text);

  if (res.status === 409) {
    message.ack();
    return;
  }

  if (res.status >= 500) {
    message.retry();
  } else {
    message.ack();
  }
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
    const bookmarksEndpoint = `${base}/internal/bookmarks`;

    console.log("[InboundParse Consumer] queue", batch.messages);

    for (const message of batch.messages) {
      const body = message.body as EmailInboundParseQueueMessage | null;
      const original_url =
        typeof body?.original_url === "string" ? body.original_url.trim() : "";
      const creator_email =
        typeof body?.creator_email === "string"
          ? body.creator_email.trim()
          : "";
      const subjectTrimmed =
        typeof body?.subject === "string" ? body.subject.trim() : "";

      const isParticipantFlow = subjectTrimmed.length === 6;

      if (isParticipantFlow) {
        if (!creator_email) {
          console.warn("[InboundParse Consumer] invalid message (participant)", body);
          message.ack();
          continue;
        }
      } else if (!original_url || !creator_email) {
        console.warn("[InboundParse Consumer] invalid message", body);
        message.ack();
        continue;
      }

      try {
        if (isParticipantFlow) {
          const endpoint = `${base}/internal/notes/${encodeURIComponent(subjectTrimmed)}/participants`;
          const res = await fetch(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-internal-secret": env.INTERNAL_SECRET,
            },
            body: JSON.stringify({ email: creator_email }),
          });
          await settleAfterInboundApi(
            res,
            message,
            subjectTrimmed,
            "[InboundParse Consumer] participant added",
          );
          continue;
        }

        const res = await fetch(bookmarksEndpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-internal-secret": env.INTERNAL_SECRET,
          },
          body: JSON.stringify({ original_url, creator_email }),
        });
        await settleAfterInboundApi(
          res,
          message,
          original_url.slice(0, 80),
          "[InboundParse Consumer] bookmark created",
        );
      } catch (err) {
        console.error(
          "[InboundParse Consumer] request error",
          isParticipantFlow ? subjectTrimmed : original_url,
          err,
        );
        message.retry();
      }
    }
  },
} satisfies ExportedHandler<Env>;
