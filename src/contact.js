// Contact form handler: POST /api/contact (called from src/worker.js)
// Receives the website contact form and emails it to you via Resend.
//
// Required environment variables (Worker > Settings > Variables and Secrets):
//   RESEND_API_KEY   (secret)  Resend API key with "Sending access" only
//   CONTACT_TO                 e.g. founder@foundryagentlabs.com
//   CONTACT_FROM               e.g. Foundry Website <website@foundryagentlabs.com>
//                              (must be on a domain verified in Resend)
// Optional:
//   TURNSTILE_SECRET (secret)  enables Cloudflare Turnstile verification
//   ALLOWED_ORIGINS            comma-separated, e.g. https://foundryagentlabs.com,https://www.foundryagentlabs.com

const TOPICS = {
  'ai-agents': 'AI agents',
  'agentic-workflows': 'Agentic workflows',
  'software': 'Software / application',
  'integrations': 'MCP / integrations',
  'monday': 'monday.com',
  'support': 'Ongoing support',
  'aura-pilot': 'AURA OS pilot',
  'not-sure': 'Not sure yet',
};
const TIMELINES = ['', 'As soon as possible', 'Within 1–3 months', '3+ months', 'Just exploring'];
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// Strip control characters (prevents header injection in subject/reply-to) and trim to a max length.
const clean = (v, max, keepNewlines = false) => {
  if (typeof v !== 'string') return '';
  const re = keepNewlines ? /[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g;
  return v.replace(re, ' ').trim().slice(0, max);
};

export async function handleContact(request, env) {
  // 1. Only accept requests from your own site
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  let sameHost = false;
  try { sameHost = !!origin && new URL(origin).host === new URL(request.url).host; } catch { /* malformed Origin */ }
  if (!sameHost && !allowed.includes(origin)) return json({ ok: false, error: 'Request not allowed.' }, 403);

  // 2. Basic size and type limits
  if (!(request.headers.get('Content-Type') || '').includes('application/json')) return json({ ok: false, error: 'Invalid request.' }, 415);
  const raw = await request.text();
  if (raw.length > 20000) return json({ ok: false, error: 'Message is too long.' }, 413);
  let d;
  try { d = JSON.parse(raw); } catch { return json({ ok: false, error: 'Invalid request.' }, 400); }

  // 3. Bot checks: honeypot field filled, or form submitted impossibly fast -> pretend success, send nothing
  if (d.website || (typeof d.elapsed === 'number' && d.elapsed < 2500)) return json({ ok: true });

  // 4. Validate input (allow-list for choice fields, length limits for text)
  const topic = TOPICS[d.topic];
  const name = clean(d.name, 100);
  const email = clean(d.email, 200);
  const company = clean(d.company, 150);
  const timeline = TIMELINES.includes(d.timeline) ? d.timeline : '';
  const message = clean(d.message, 5000, true);
  if (!topic) return json({ ok: false, error: 'Please choose what you are interested in.' }, 400);
  if (!name || !EMAIL_RE.test(email) || message.length < 5) return json({ ok: false, error: 'Please fill in your name, a valid email and a short message.' }, 400);

  // 5. Optional Cloudflare Turnstile check
  if (env.TURNSTILE_SECRET) {
    const form = new FormData();
    form.append('secret', env.TURNSTILE_SECRET);
    form.append('response', clean(d.turnstileToken, 2048));
    form.append('remoteip', request.headers.get('CF-Connecting-IP') || '');
    const ts = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form }).then(r => r.json()).catch(() => ({}));
    if (!ts.success) return json({ ok: false, error: 'Spam check failed. Please try again.' }, 400);
  }

  if (!env.RESEND_API_KEY || !env.CONTACT_TO || !env.CONTACT_FROM) {
    console.error('[contact] missing RESEND_API_KEY / CONTACT_TO / CONTACT_FROM');
    return json({ ok: false, error: 'The form is not configured yet.' }, 500);
  }

  // 6. Send as plain text (no HTML, so no HTML-injection risk)
  const text = [
    `New enquiry from foundryagentlabs.com`,
    ``,
    `Interested in: ${topic}`,
    `Name:         ${name}`,
    `Email:        ${email}`,
    `Company:      ${company || '-'}`,
    `Timeline:     ${timeline || '-'}`,
    `Country:      ${request.cf?.country || '-'}`,
    ``,
    `Message:`,
    message,
  ].join('\n');

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.CONTACT_FROM,
      to: [env.CONTACT_TO],
      reply_to: email,
      subject: `[Website] ${topic}: ${name}${company ? ` (${company})` : ''}`.slice(0, 200),
      text,
    }),
  });

  if (!res.ok) {
    console.error('[contact] Resend error', res.status, await res.text());
    return json({ ok: false, error: 'Could not send right now.' }, 502);
  }
  return json({ ok: true });
}
