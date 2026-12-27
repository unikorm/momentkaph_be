import type http from 'http';
import { sendEmail } from '../lib/resend.js';
import { reserveConfirmation } from '../lib/confirmationLimit.js';
import { validateContactForm, type ContactRequest } from '../lib/validate.js';
import { approvalTemplate, emailFormTemplate } from '../templates/email.js';

const MAX_BODY_BYTES = 4 * 1024; // 4 KB — nginx caps this too, this is the in-app second line of defense

export async function emailHandler(req: http.IncomingMessage, res: http.ServerResponse, requestId: string): Promise<void> {
  let data: ContactRequest; // simple JSON <key:string, value:string> expected, but we validate it thoroughly in the next step

  try {
    data = await readBody(req); // it is first line of defense against malicious payloads and malformed requests
  } catch (err) {
    console.error(`[${requestId}] Failed to read request body or parse JSON -> `, err instanceof Error ? err.message : err);
    res.writeHead(404);
    res.end();
    return;
  }

  const result = validateContactForm(data); // check buisness rules, security and honeypot before talking to resend API
  if (result.status === 'invalid') {
    console.error(`[${requestId}] Validation errors:`, result.errors);
    res.writeHead(404);
    res.end();
    return;
  }

  const { name, email, phone, message } = result.value;

  const timestamp = new Date().toLocaleString('sk-SK', { timeZone: 'Europe/Bratislava' });
  const html = emailFormTemplate({ name, email, phone, message, timestamp }); // create HTML content using the template

  try {
    const sentEmailResponse = await sendEmail({ // send the email via Resend API
      from: process.env.RESEND_FROM_EMAIL!,
      to: process.env.RESEND_EMAIL_RECIPIENT!,
      subject: `momentkaph.sk - new request from ${name}`,
      html,
    });
    res.writeHead(200);
    res.end();

    // Fire-and-forget: the submitter already has their 200, so the confirmation
    // mail must not hold the request open. Failures are logged, never surfaced.
    void sendApprovalEmail(email, name, requestId);
    console.log(`[${requestId}] Email sent successfully, Resend ID: ${sentEmailResponse.id}`);
  } catch (err) {
    console.error(`[${requestId}] Email send failed:`, err instanceof Error ? err.message : err);
    res.writeHead(404);
    res.end();
  }
}

// helpers
async function sendApprovalEmail(to: string, name: string, requestId: string): Promise<void> {
  if (!reserveConfirmation(to)) {
    console.error(`[${requestId}] Confirmation email skipped: limit reached`);
    return;
  }

  try {
    let html = approvalTemplate({ name });
    await sendEmail({
      from: process.env.RESEND_FROM_EMAIL!,
      to,
      subject: 'Ďakujem za správu - momentkaph.sk',
      html,
    });
  } catch (err) { // best effort only — the contact form itself already succeeded
    console.error(`[${requestId}] Approval email send failed:`, err instanceof Error ? err.message : err);
  }
}

function readBody(req: http.IncomingMessage): Promise<ContactRequest> {
  return new Promise((resolve, reject) => {
    const contentType = (req.headers['content-type'] ?? '').trim();
    if (!/^application\/json\s*(?:;|$)/i.test(contentType)) { // only JSON bodies, charset parameter allowed
      req.destroy(); // prevent further data events from being emitted
      reject(new Error(`Unsupported Content-Type: ${contentType || 'missing'}`));
      return;
    }

    const declaredLength = Number(req.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) { // cheap reject before reading a single byte
      req.destroy();
      reject(new Error(`Payload too large: ${declaredLength} bytes declared`));
      return;
    }

    let chunks: Buffer[] = [];
    let received = 0;
    let settled = false;

    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      chunks = [];
      fn();
    };

    req.on('data', (c: Buffer) => {
      received += c.length;
      if (received > MAX_BODY_BYTES) { // chunked/lying senders get caught here
        req.destroy();
        settle(() => reject(new Error(`Payload too large, content-length lying: over ${MAX_BODY_BYTES} bytes`)));
        return;
      }
      chunks.push(c);
    });

    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString())); }
      catch { reject(new Error('Invalid JSON')); }
      finally { chunks = []; } // free memory
    });

    req.on('error', (err) => { settle(() => reject(err)); });
  });
}
