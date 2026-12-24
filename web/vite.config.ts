/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };
import { landing } from './vite.landing.ts';

/** A host name that is this Mac or something on its own network (by its spelling: names are not looked up). */
export function privateHost(name: string) {
  const h = name.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || !h.includes('.') && !h.includes(':')) return true;
  if (h.includes(':')) return h === '::' || h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith('::ffff:');
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (!m) return /^\d+$/.test(h) || /^0x/i.test(h); // (an address written as one number)
  const [a, b] = [+m[1], +m[2]];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

// Development only: /__fetch?url=… fetches a calendar link for the page (a browser page can't read other sites;
// the Mac app fetches them itself).
const devFetch = {
  name: 'dev-fetch',
  configureServer(server: { middlewares: { use: (path: string, fn: (req: { url?: string; headers?: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } }, res: { statusCode: number; setHeader: (k: string, v: string) => void; end: (s: string) => void }) => void) => void } }) {
    server.middlewares.use('/__fetch', async (req, res) => {
      // only for this Mac's own browser — `--host` shows the dev app on the Wi-Fi, but it mustn't be anyone's proxy
      const from = req.socket?.remoteAddress ?? '';
      if (!/^(127\.|::1$|::ffff:127\.)/.test(from)) return void ((res.statusCode = 403), res.end('local only'));
      // …and only when asked for by the dev app's own page: a request another site's page makes this Mac's browser
      // send names that site in Origin, and a rebound DNS name in Host
      const host = String(req.headers?.host ?? '');
      const origin = String(req.headers?.origin ?? '');
      const own = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
      if (!own.test(host) || (origin && !own.test(origin.replace(/^https?:\/\//i, '')))) return void ((res.statusCode = 403), res.end('local only'));
      const url = new URL(req.url ?? '', 'http://x').searchParams.get('url') ?? '';
      if (!/^https?:\/\//i.test(url)) return void ((res.statusCode = 400), res.end('bad url'));
      try {
        // a calendar link is on the internet: never this Mac, the router or another machine on the network (followed
        // by hand, so a public address can't send it on to one of those)
        let at = url;
        let r: Response | undefined;
        for (let hop = 0; hop < 5; hop++) {
          if (privateHost(new URL(at).hostname)) return void ((res.statusCode = 403), res.end('private address'));
          r = await fetch(at, { headers: { Accept: 'text/calendar, text/plain, */*' }, redirect: 'manual' });
          const next = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null;
          if (!next) break;
          at = new URL(next, at).href;
          if (!/^https?:$/i.test(new URL(at).protocol)) return void ((res.statusCode = 400), res.end('bad url'));
          r = undefined;
        }
        if (!r) return void ((res.statusCode = 502), res.end('too many redirects'));
        res.statusCode = r.status;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(await r.text());
      } catch (e) {
        res.statusCode = 502;
        res.end(String(e));
      }
    });
  },
};

export default defineConfig({
  plugins: [react(), devFetch, landing()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: { port: 5173 },
  // Tests read the stylesheet's text (theme.test.ts checks every theme defines every colour).
  // (testTimeout: the stress tests take a few seconds; a busy machine or CI runner mustn't turn that into a failure)
  test: { css: { include: [/styles\.css/] }, testTimeout: 20_000 },
});
