import type { ExportedHandler, Queue } from '@cloudflare/workers-types';
import { extractUrlsFromTextAndHtml } from './extract-urls';

export interface EmailInboundParseQueueMessage {
  original_url: string;
  creator_email: string;
}

export interface Env {
  EMAIL_INBOUND_PARSE_QUEUE: Queue<EmailInboundParseQueueMessage>;
  INTERNAL_SECRET: string;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i]! ^ bb[i]!;
  }
  return diff === 0;
}

function formFieldString(fd: FormData, key: string): string {
  const v = fd.get(key);
  if (typeof v === 'string') return v;
  return '';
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
      if (typeof env.from === 'string') {
        const addr = env.from.trim();
        if (addr.includes('@')) return addr;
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
    if (addr.includes('@')) return addr;
  }
  if (from.includes('@')) return from;
  return null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ success: false, error: 'Method Not Allowed' }), {
        status: 405,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const expected = env.INTERNAL_SECRET;
    if (!expected) {
      console.error('[Producer] INTERNAL_SECRET is not configured');
      return new Response(JSON.stringify({ success: false, error: 'Server misconfigured' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const provided = request.headers.get('x-webhook-secret');
    if (provided === null || !timingSafeEqualString(provided, expected)) {
      return new Response(JSON.stringify({ success: false, error: 'Forbidden' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    let fd: FormData;
    try {
      fd = await request.formData();
    } catch (err) {
      console.error('[Producer] formData failed', err);
      return new Response(JSON.stringify({ success: false, error: 'Invalid body' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const text = formFieldString(fd, 'text');
    const html = formFieldString(fd, 'html');
    const from = formFieldString(fd, 'from');
    const envelope = formFieldString(fd, 'envelope');

    const creator_email = extractCreatorEmail(envelope, from);
    const urls = extractUrlsFromTextAndHtml(text, html);

    if (!creator_email) {
      console.warn('[Producer] missing creator_email');
      return new Response(
        JSON.stringify({
          success: true,
          message: 'No creator email; nothing enqueued',
          enqueued: 0,
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }

    if (urls.length === 0) {
      return new Response(
        JSON.stringify({
          success: true,
          message: 'No URLs extracted; nothing enqueued',
          enqueued: 0,
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }

    let enqueued = 0;
    for (const original_url of urls) {
      try {
        await env.EMAIL_INBOUND_PARSE_QUEUE.send({
          original_url,
          creator_email,
        });
        enqueued++;
      } catch (err) {
        console.error('[Producer] queue send failed', original_url, err);
        return new Response(
          JSON.stringify({
            success: false,
            error: 'Failed to enqueue',
            enqueued,
          }),
          {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: 'Enqueued',
        enqueued,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      },
    );
  },
} satisfies ExportedHandler<Env>;
