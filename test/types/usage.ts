// Compiled by `npm run test:types`: the public types must accept real code and refuse mistakes.
import express from 'express';
import {
  defineConfig,
  defineRoute,
  definePlugin,
  createApp,
  resolveConfig,
  createCache,
  HttpError,
  NotFoundError,
  validate,
  defineEnv,
  type Context,
  type MethodHandler,
} from '../../src/index.js';
import { createTestClient, createTestCluster } from '../../src/test.js';

// white.config.ts
export const config = defineConfig({
  port: 8080,
  trustProxy: 1,
  cookies: { secret: 'a-long-enough-secret-value' },
  static: { maxAge: '7d', versioned: '365d' },
  server: { keepAliveTimeout: 65_000, headersTimeout: 66_000 },
  security: {
    cors: { origin: ['https://app.example.com', /\.example\.com$/], credentials: true, paths: ['/api'] },
    rateLimit: { limit: 100, api: { limit: 20 } },
  },
  mesh: { name: 'web', peers: { billing: { url: 'http://billing:3000', secret: 'x'.repeat(24), required: true } } },
  plugins: ['white-auth', ['white-cache', { ttl: 60 }], (app, ctx) => void app.use((req, res, next) => next())],
});

// a route file with a default function
export default defineRoute((router, ctx) => {
  router.get('/', async (req, res) => {
    req.log.info({ id: req.id }, 'hello');
    const posts = await ctx.cache.wrap('posts', async () => [1, 2, 3], '30s');
    const total: number = posts.length;
    const invoices = await ctx.mesh?.peer('billing').json<{ id: number }[]>('GET', '/api/internal/invoices', { query: { page: 1 } });
    if (req.wantsJson) res.json({ total, invoices });
    else res.type('text').send(String(total));
    res.secureCookie('sid', 'abc', { signed: true, maxAge: 1000 });
    if (!req.ctx.dev) throw new NotFoundError();
    throw new HttpError(418, 'teapot', { why: 'short and stout' });
  });
});

// method exports
export const GET: MethodHandler = (req, res) => {
  res.json({ cookies: req.cookies, signed: req.signedCookies });
};
export const POST: MethodHandler = [validate({ body: { safeParse: (v) => ({ success: true, data: v }) } }), (req, res) => void res.status(201).json(req.valid?.body)];

// a plugin
export const plugin = definePlugin<{ ttl: number }>((app, ctx: Context, options) => {
  ctx.onClose(() => console.log('bye', options?.ttl), { name: 'plugin' });
  app.locals.ready = ctx.state;
});

// programmatic use
const env = defineEnv({ PORT: 'port', DEBUG: { type: 'boolean', default: false }, LEVEL: ['debug', 'info'] as const });
const { app, ctx, start, stop } = await createApp(resolveConfig({ port: Number(env.PORT) }));
app satisfies express.Express;
const server = await start({ signals: false });
server.close();
await stop();
ctx.routes.map((r) => `${r.method} ${r.path} (${r.file})`);
createCache({ ttl: '5m', max: 10 }).get<string>('x')?.toUpperCase();

// test helpers
const client = await createTestClient({ dirs: { routes: 'test/routes' } });
const res = await client.get('/api/status', { headers: { accept: 'application/json' } });
const ok: boolean = res.json?.ok;
await client.post('/login', { form: { user: 'a' } });
await client.close();
const cluster = await createTestCluster({ web: { peers: ['billing'] }, billing: {} });
await cluster.services.web.get('/invoices');
await cluster.close();
void ok;

// ── things that must NOT compile ─────────────────────────────────────────
// @ts-expect-error cors origin `true` is refused
defineConfig({ security: { cors: { origin: true } } });
// @ts-expect-error a misspelled key
defineConfig({ plugin: [] });
// @ts-expect-error static takes durations, not booleans (except false)
defineConfig({ static: { maxAge: true } });
// @ts-expect-error a route function takes (router, ctx)
defineRoute((app: string) => {});
// @ts-expect-error unknown peer option
defineConfig({ mesh: { name: 'x', peers: { a: { url: 'http://a', colour: 'red' } } } });
