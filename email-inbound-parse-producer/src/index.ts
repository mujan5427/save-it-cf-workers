import type { ExportedHandler, Queue } from "@cloudflare/workers-types";
import { simpleParser } from "mailparser";
import { extractUrlsFromTextAndHtml } from "./extract-urls";

export interface EmailInboundParseQueueMessage {
  original_url: string;
  creator_email: string;
  subject: string;
}

export interface Env {
  EMAIL_INBOUND_PARSE_QUEUE: Queue<EmailInboundParseQueueMessage>;
}

async function formFieldStringAsync(
  fd: FormData,
  key: string,
): Promise<string> {
  const v = fd.get(key);
  if (v === null) return "";
  if (typeof v === "string") return v;
  return (v as Blob).text();
}

/**
 * 對齊後端 email.service：表單的 text/html 為空時，用 mailparser 解析 SendGrid 的 raw MIME（`email`）。
 */
async function resolveEmailBody(fd: FormData): Promise<{
  text: string;
  html: string;
  subject: string;
}> {
  const text = await formFieldStringAsync(fd, "text");
  const html = await formFieldStringAsync(fd, "html");
  const subject = await formFieldStringAsync(fd, "subject");

  if (text.trim() !== "" || html.trim() !== "") {
    return { text, html, subject };
  }

  const rawMime = await formFieldStringAsync(fd, "email");
  if (rawMime.trim() === "") {
    return { text, html, subject };
  }

  try {
    const parsed = await simpleParser(rawMime);
    const htmlBody = parsed.html;
    return {
      text: parsed.text ?? "",
      html: typeof htmlBody === "string" ? htmlBody : "",
      subject: subject.trim() !== "" ? subject : (parsed.subject ?? ""),
    };
  } catch (err) {
    console.error("[Producer] mailparser failed", err);
    return { text, html, subject };
  }
}

/**
 * 對齊 mailparser envelope：優先 envelope JSON 的 from，否則解析 from 表頭字串。
 */
function extractCreatorEmail(
  envelopeStr: string,
  fromStr: string,
): string | null {
  const trimmedEnv = envelopeStr.trim();
  if (trimmedEnv) {
    try {
      const env = JSON.parse(trimmedEnv) as { from?: string };
      if (typeof env.from === "string") {
        const addr = env.from.trim();
        if (addr.includes("@")) return addr;
      }
    } catch {
      /* ignore */
    }
  }
  const from = fromStr.trim();
  if (!from) return null;
  const angle = from.match(/<([^>]+)>/);
  if (angle?.[1]) {
    const addr = angle[1].trim();
    if (addr.includes("@")) return addr;
  }
  if (from.includes("@")) return from;
  return null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "POST") {
      return new Response(
        JSON.stringify({ success: false, error: "Method Not Allowed" }),
        {
          status: 405,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    let fd: FormData;
    try {
      fd = await request.formData();
    } catch (err) {
      console.error("[Producer] formData failed", err);
      return new Response(
        JSON.stringify({ success: false, error: "Invalid body" }),
        {
          status: 400,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    const { text, html, subject } = await resolveEmailBody(fd);
    const from = await formFieldStringAsync(fd, "from");
    const envelope = await formFieldStringAsync(fd, "envelope");
    const creator_email = extractCreatorEmail(envelope, from);

    const textForUrls = [subject, text]
      .filter((s) => s.trim() !== "")
      .join("\n");
    const urls = extractUrlsFromTextAndHtml(textForUrls, html);

    console.log("[Producer] request data", {
      creator_email,
      urls,
      textLen: text.length,
      htmlLen: html.length,
      subjectLen: subject.length,
      subject,
    });

    if (!creator_email) {
      console.warn("[Producer] missing creator_email");
      return new Response(
        JSON.stringify({
          success: true,
          message: "No creator email; nothing enqueued",
          enqueued: 0,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    if (urls.length === 0) {
      return new Response(
        JSON.stringify({
          success: true,
          message: "No URLs extracted; nothing enqueued",
          enqueued: 0,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    let enqueued = 0;
    for (const original_url of urls) {
      try {
        await env.EMAIL_INBOUND_PARSE_QUEUE.send({
          original_url,
          creator_email,
          subject,
        });

        console.log("[Producer] enqueued", original_url);
        enqueued++;
      } catch (err) {
        console.error("[Producer] queue send failed", original_url, err);
        return new Response(
          JSON.stringify({
            success: false,
            error: "Failed to enqueue",
            enqueued,
          }),
          {
            status: 500,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: "Enqueued",
        enqueued,
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  },
} satisfies ExportedHandler<Env>;
