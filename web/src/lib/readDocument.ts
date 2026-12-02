// A dropped file as text, read on this device: a PDF (pdf.js, loaded only when one is dropped), an email (.eml: its
// readable part, decoded), a calendar file (.ics) or anything plain. Nothing is uploaded.
const MAX_BYTES = 25 * 1024 * 1024; // (a bigger file isn't an invitation)
const MAX_PAGES = 30;

export async function readDocument(file: File): Promise<{ text: string; kind: 'pdf' | 'email' | 'ics' | 'text' | 'image' }> {
  if (file.size > MAX_BYTES) throw new Error('That file is too large to read (over 25 MB).');
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return { text: await pdfText(file), kind: 'pdf' };
  // an image (a screenshot of a booking): its words, read by the Mac's own text recognition — in the Mac app only
  if ((/^image\//.test(file.type) || /\.(?:png|jpe?g|gif|heic|webp|tiff?|bmp)$/.test(name)) && '__TAURI_INTERNALS__' in globalThis) {
    const { invoke } = await import('@tauri-apps/api/core');
    let r: { available?: boolean; text?: string };
    try { r = JSON.parse(await invoke<string>('ocr_image', new Uint8Array(await file.arrayBuffer()))); } catch { r = {}; }
    if (!r.available) throw new Error('This Mac can’t read the words in images (it needs macOS 26) — paste the text instead.');
    if (!r.text?.trim()) throw new Error('No words found in that image.');
    return { text: r.text, kind: 'image' };
  }
  if (/^(?:image|video|audio)\//.test(file.type) || /\.(?:png|jpe?g|gif|heic|webp|tiff?|bmp|mp[34]|mov|zip|gz|dmg|exe|docx?|xlsx?|pptx?|pages|key|numbers)$/.test(name))
    throw new Error('That kind of file can’t be read here — paste its text, or drop a PDF, email, .ics, text file or (in the Mac app) a screenshot.');
  const raw = await file.text();
  // (bytes that aren't text: many replacement characters or control codes in the first few KB)
  const head = raw.slice(0, 4000);
  if (head && ((head.match(/\uFFFD|[\x00-\x08\x0E-\x1F]/g)?.length ?? 0) / head.length > 0.05)) throw new Error('That file isn’t text — nothing to read in it.');
  if (!raw.trim()) throw new Error('That file is empty.');
  if (name.endsWith('.ics') || /BEGIN:VCALENDAR/i.test(raw.slice(0, 2000))) return { text: raw, kind: 'ics' };
  if (name.endsWith('.eml') || /^(?:received|from|return-path|mime-version):/im.test(raw.slice(0, 500))) return { text: emailText(raw), kind: 'email' };
  return { text: raw, kind: 'text' };
}

// pdf.js reads a page's text with `for await (… of stream)`; the Mac app's WebKit can't loop over a stream that way yet
// ("undefined is not a function"), so it's taught to here
function streamsIterable() {
  const RS = globalThis.ReadableStream?.prototype as (ReadableStream & { [Symbol.asyncIterator]?: unknown }) | undefined;
  if (!RS || RS[Symbol.asyncIterator]) return;
  Object.defineProperty(RS, Symbol.asyncIterator, {
    configurable: true,
    writable: true,
    value: async function* (this: ReadableStream) {
      const reader = this.getReader();
      try {
        for (;;) { const { done, value } = await reader.read(); if (done) return; yield value; }
      } finally { reader.releaseLock(); }
    },
  });
}

async function pdfText(file: File) {
  streamsIterable();
  const pdfjs = await import('pdfjs-dist');
  const data = new Uint8Array(await file.arrayBuffer());
  let task;
  let doc;
  try {
    pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
    task = pdfjs.getDocument({ data: data.slice() });
    doc = await task.promise;
  } catch {
    // the worker couldn't start (a webview that won't run it): read on the page itself — slower, same result
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = await import('pdfjs-dist/build/pdf.worker.min.mjs');
    task = pdfjs.getDocument({ data });
    doc = await task.promise;
  }
  const pages: string[] = [];
  for (let i = 1; i <= Math.min(doc.numPages, MAX_PAGES); i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    // lines in reading order, from where each piece sits on the page: top to bottom, then left to right. (A PDF
    // stores its text in whatever order it was drawn — a ticket's table can come out with all its times first.)
    const items = (content.items as { str: string; transform: number[] }[]).filter((it) => it.str?.trim()).map((it) => ({ s: it.str, x: it.transform[4], y: it.transform[5] }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const rows: { y: number; parts: typeof items }[] = [];
    for (const it of items) { const r = rows.at(-1); if (r && Math.abs(r.y - it.y) <= 2) r.parts.push(it); else rows.push({ y: it.y, parts: [it] }); }
    const lines = rows.map((r) => r.parts.sort((a, b) => a.x - b.x).map((p) => p.s).join(' '));
    pages.push(lines.map((l) => l.replace(/\s+/g, ' ').trim()).join('\n'));
  }
  await task.destroy();
  return pages.join('\n\n');
}

/** An email's readable text: its headers (From, Sent/Date, Subject) and its text/plain part, decoded. */
export function emailText(raw: string) {
  const [head, ...rest] = raw.split(/\r?\n\r?\n/);
  const body = rest.join('\n\n');
  const header = (k: string) => new RegExp(`^${k}:\\s*(.+(?:\\r?\\n[ \\t].+)*)`, 'im').exec(head)?.[1].replace(/\r?\n[ \t]+/g, ' ').trim();
  const keep = ['From', 'Date', 'Subject'].map((k) => (header(k) ? `${k === 'Date' ? 'Sent' : k}: ${decodeWords(header(k)!)}` : '')).filter(Boolean);
  // the readable part, however deep: a booking with a PDF attached is multipart/mixed holding multipart/alternative
  const body0 = bestPart(head, body, 0);
  return [...keep, '', body0].join('\n');
}
/** A MIME entity's text: its plain part (else its HTML, as text), looking inside nested parts, decoded in its charset. */
function bestPart(head: string, body: string, depth: number): string {
  const ctype = /^content-type:\s*([^\r\n]+(?:\r?\n[ \t][^\r\n]+)*)/im.exec(head)?.[1] ?? 'text/plain';
  const enc = /^content-transfer-encoding:\s*(\S+)/im.exec(head)?.[1] ?? '';
  const charset = /charset="?([^";\s]+)"?/i.exec(ctype)?.[1];
  const boundary = /boundary="?([^";\r\n]+)"?/i.exec(ctype)?.[1];
  if (boundary && depth < 6) {
    const parts = body.split(`--${boundary}`).slice(1).filter((p) => !p.startsWith('--')).map((p) => {
      const [h, ...b] = p.replace(/^\r?\n/, '').split(/\r?\n\r?\n/);
      return { h, b: b.join('\n\n') };
    });
    const kind = (p: { h: string }) => /^content-type:\s*([^;\r\n]+)/im.exec(p.h)?.[1].toLowerCase() ?? 'text/plain';
    const attached = (p: { h: string }) => /^content-disposition:\s*attachment/im.test(p.h);
    const pick = parts.find((p) => kind(p) === 'text/plain' && !attached(p)) ?? parts.find((p) => kind(p) === 'text/html' && !attached(p));
    if (pick) return bestPart(pick.h, pick.b, depth + 1);
    for (const p of parts) if (kind(p).startsWith('multipart/')) { const t = bestPart(p.h, p.b, depth + 1); if (t.trim()) return t; }
    return '';
  }
  const text = decode(body, enc, charset);
  return /text\/html/i.test(ctype) ? htmlText(text) : text;
}

function decode(s: string, encoding: string, charset?: string) {
  const td = () => { try { return new TextDecoder(charset || 'utf-8'); } catch { return new TextDecoder(); } }; // (windows-1252, iso-8859-1…)
  if (/base64/i.test(encoding)) {
    try { return td().decode(Uint8Array.from(atob(s.replace(/\s+/g, '')), (c) => c.charCodeAt(0))); } catch { return s; }
  }
  if (/quoted-printable/i.test(encoding)) {
    const bytes = s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
    try { return td().decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0))); } catch { return bytes; }
  }
  return s;
}
/** "=?UTF-8?Q?Caf=C3=A9?=" in a header, readable. */
function decodeWords(s: string) {
  return s.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_, _cs: string, enc: string, t: string) => decode(enc.toUpperCase() === 'B' ? t : t.replace(/_/g, ' '), enc.toUpperCase() === 'B' ? 'base64' : 'quoted-printable'));
}
/** An HTML email's words, line by line (no markup runs: it's parsed inert and only its text is kept). */
export function htmlText(html: string) {
  if (typeof DOMParser === 'undefined') {
    // (no DOM here: tags dropped as text — nothing is ever rendered or run)
    return html.replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h\d)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, style, head').forEach((n) => n.remove());
  doc.querySelectorAll('br, p, div, li, tr, h1, h2, h3, h4, td').forEach((n) => n.append('\n'));
  return (doc.body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
}
