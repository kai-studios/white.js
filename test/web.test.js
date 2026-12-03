import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { scanRoutes, shadowedPairs } from '../src/core/routes.js';
import { resolveConfig, misspelledKeys } from '../src/core/config.js';
import { normalizeCors } from '../src/http/cors.js';
import { wantsJson } from '../src/http/negotiate.js';
import { RouteLoadError, ConfigError, defineConfig, defineRoute, definePlugin } from '../src/index.js';
import { makeFiles } from '../src/cli/commands/make.js';
import { createTestClient } from '../src/test.js';
import { tmpProject } from './helpers/project.js';
import { build } from './helpers/silent.js';

const PKG = { 'package.json': { type: 'module' } };
const json = (body) => `export default (router) => router.get('/', (req, res) => res.json(${body}));\n`;

// A project on disk, an app on a free port, and everything cleaned up afterwards
async function withApp(files, config, fn) {
  const project = tmpProject({ ...PKG, ...files });
  const client = await createTestClient(config, { root: project.root });
  try {
    return await fn(client, project);
  } finally {
    await client.close();
    project.cleanup();
  }
}

// ── Routing: scanner ──────────────────────────────────────────────────────

const scan = async (files) => {
  const p = tmpProject(files);
  const result = await scanRoutes(path.join(p.root, 'routes'), p.root);
  p.cleanup();
  return result;
};

test('files and folders starting with _ are private, except _middleware.js', async () => {
  const { routes, middleware, problems } = await scan({
    'routes/client/index.js': 'x',
    'routes/client/_helpers.js': 'x',
    'routes/client/_shared/thing.js': 'x',
    'routes/client/blog/_middleware.js': 'x',
    'routes/_common/anything.js': 'x',
  });
  assert.deepEqual(problems, []);
  assert.deepEqual(routes.map((r) => r.url), ['/']);
  assert.deepEqual(middleware.map((m) => [m.url, m.group]), [['/blog', 'client']]);
});

test('_middleware.js is listed shallow before deep, with the URL of its folder', async () => {
  const { middleware } = await scan({
    'routes/api/admin/users/_middleware.js': 'x',
    'routes/api/_middleware.js': 'x',
    'routes/api/admin/_middleware.js': 'x',
    'routes/client/_middleware.js': 'x',
    'routes/client/shop/[id]/_middleware.js': 'x',
  });
  assert.deepEqual(middleware.map((m) => m.url), ['/api', '/api/admin', '/api/admin/users', '/', '/shop/:id']);
});

test('catch-all segments: [...name] is last, lowest priority, and its own shape', async () => {
  const { routes, problems } = await scan({
    'routes/client/docs/[...path].js': 'x',
    'routes/client/docs/[id].js': 'x',
    'routes/client/docs/intro.js': 'x',
  });
  assert.deepEqual(problems, []);
  assert.deepEqual(routes.map((r) => r.url), ['/docs/intro', '/docs/:id', '/docs/*path']);
  assert.deepEqual(shadowedPairs(routes).map((p) => p.dynamic.url), ['/docs/:id'], 'a catch-all is not reported as shadowed by static routes');
});

test('a catch-all in the middle, with a bad name, or twice for one URL is an error', async () => {
  const middle = await scan({ 'routes/client/[...a]/x.js': 'x' });
  assert.match(middle.problems[0].message, /must be the last one/);
  const bad = await scan({ 'routes/client/[...1x].js': 'x', 'routes/client/[...].js': 'x' });
  assert.equal(bad.problems.length, 2);
  const twice = await scan({ 'routes/client/[...a].js': 'x', 'routes/client/[...b].js': 'x' });
  assert.equal(twice.problems[0].code, 'ROUTE_CONFLICT');
  const guard = await scan({ 'routes/client/[...a]/_middleware.js': 'x' });
  assert.ok(guard.problems.length);
});

// ── Routing: running app ──────────────────────────────────────────────────

test('catch-all routes receive the rest of the path as an array', async () => {
  await withApp({ 'routes/client/docs/[...path].js': "export default (router) => router.get('/', (req, res) => res.json(req.params.path));\n" }, { dirs: { routes: 'routes' } }, async (client) => {
    assert.deepEqual((await client.get('/docs/a/b/c')).json, ['a', 'b', 'c']);
    assert.deepEqual((await client.get('/docs/one')).json, ['one']);
    assert.equal((await client.get('/docs')).status, 404);
  });
});

test('a route file can export GET, POST ... instead of a default function', async () => {
  const files = {
    'routes/api/items.js': `
      export const GET = (req, res) => res.json({ method: 'GET', ctx: req.ctx === undefined ? 'no' : 'yes' });
      export const POST = [(req, res, next) => { res.set('x-checked', '1'); next(); }, (req, res) => res.status(201).json(req.body)];
      export const DELETE = (req, res) => res.status(204).end();
    `,
  };
  await withApp(files, { dirs: { routes: 'routes' } }, async (client) => {
    const get = await client.get('/api/items');
    assert.deepEqual(get.json, { method: 'GET', ctx: 'yes' });
    const post = await client.post('/api/items', { json: { a: 1 } });
    assert.equal(post.status, 201);
    assert.equal(post.headers.get('x-checked'), '1');
    assert.deepEqual(post.json, { a: 1 });
    assert.equal((await client.delete('/api/items')).status, 204);
    const put = await client.put('/api/items', { json: {} });
    assert.equal(put.status, 404);
    assert.ok(client.ctx.routes.some((r) => r.method === 'POST' && r.path === '/api/items'));
  });
});

test('method exports and a default function work together; a wrong export stops the start', async () => {
  const both = {
    'routes/api/mix.js': `
      export default (router) => router.get('/extra', (req, res) => res.json({ extra: true }));
      export const GET = (req, res) => res.json({ main: true });
    `,
  };
  await withApp(both, { dirs: { routes: 'routes' } }, async (client) => {
    assert.deepEqual((await client.get('/api/mix')).json, { main: true });
    assert.deepEqual((await client.get('/api/mix/extra')).json, { extra: true });
  });

  const project = tmpProject({ ...PKG, 'routes/api/bad.js': "export const GET = 'nope';\n" });
  await assert.rejects(createTestClient({ dirs: { routes: 'routes' } }, { root: project.root }), (err) => err instanceof RouteLoadError && err.code === 'ROUTE_INVALID_EXPORT');
  project.cleanup();
});

test('lower-case method exports are not routes (and the file is skipped, not half-loaded)', async () => {
  await withApp({ 'routes/api/typo.js': "export const get = (req, res) => res.json({});\n" }, { dirs: { routes: 'routes' } }, async (client) => {
    assert.equal((await client.get('/api/typo')).status, 404);
  });
});

test('_middleware.js runs before the routes, parents before children, only inside its folder', async () => {
  const trail = (name) => `router.use((req, res, next) => { res.locals.trail = [...(res.locals.trail ?? []), '${name}']; next(); });`;
  const files = {
    'routes/api/_middleware.js': `export default (router) => { ${trail('api')} };\n`,
    'routes/api/admin/_middleware.js': `export default (router) => { ${trail('admin')} };\n`,
    'routes/api/admin/panel.js': "export default (router) => router.get('/', (req, res) => res.json(res.locals.trail));\n",
    'routes/api/open.js': "export default (router) => router.get('/', (req, res) => res.json(res.locals.trail));\n",
    'routes/client/index.js': "export default (router) => router.get('/', (req, res) => res.json(res.locals.trail ?? null));\n",
  };
  await withApp(files, { dirs: { routes: 'routes' } }, async (client) => {
    assert.deepEqual((await client.get('/api/admin/panel')).json, ['api', 'admin']);
    assert.deepEqual((await client.get('/api/open')).json, ['api']);
    assert.equal((await client.get('/')).json, null);
  });
});

test('a guard in _middleware.js protects its folder, and a request that stops there never reaches the route', async () => {
  const files = {
    'routes/api/admin/_middleware.js': `
      import { UnauthorizedError } from '${path.resolve('src/index.js').replace(/\\/g, '/')}';
      export default (router) => {
        router.use((req, res, next) => (req.get('x-key') === 'secret' ? next() : next(new UnauthorizedError())));
      };
    `,
    'routes/api/admin/data.js': json("{ secret: true }"),
    'routes/api/public.js': json("{ public: true }"),
  };
  await withApp(files, { dirs: { routes: 'routes' } }, async (client) => {
    const denied = await client.get('/api/admin/data');
    assert.equal(denied.status, 401);
    assert.equal(denied.json.error, 'Unauthorized');
    assert.equal((await client.get('/api/admin/nothing-here')).status, 401, 'the guard also covers URLs without a route');
    assert.equal((await client.get('/api/admin/data', { headers: { 'x-key': 'secret' } })).status, 200);
    assert.equal((await client.get('/api/public')).status, 200);
  });
});

test('client/_middleware.js covers pages but not the API', async () => {
  const files = {
    'routes/client/_middleware.js': "export default (router) => { router.use((req, res, next) => { res.set('x-page', '1'); next(); }); };\n",
    'routes/client/index.js': json('{}'),
    'routes/api/ping.js': json('{}'),
  };
  await withApp(files, { dirs: { routes: 'routes' } }, async (client) => {
    assert.equal((await client.get('/')).headers.get('x-page'), '1');
    assert.equal((await client.get('/api/ping')).headers.get('x-page'), null);
  });
});

test('a _middleware.js that does not export a function stops the start instead of leaving routes open', async () => {
  const project = tmpProject({ ...PKG, 'routes/api/_middleware.js': 'export const x = 1;\n', 'routes/api/a.js': json('{}') });
  await assert.rejects(createTestClient({ dirs: { routes: 'routes' } }, { root: project.root }), (err) => err instanceof RouteLoadError && err.code === 'ROUTE_INVALID_MIDDLEWARE');
  project.cleanup();
});

test('private files next to routes can be imported by them and are not served', async () => {
  const files = {
    'routes/api/_lib.js': "export const answer = 42;\n",
    'routes/api/answer.js': "import { answer } from './_lib.js';\nexport default (router) => router.get('/', (req, res) => res.json({ answer }));\n",
  };
  await withApp(files, { dirs: { routes: 'routes' } }, async (client) => {
    assert.deepEqual((await client.get('/api/answer')).json, { answer: 42 });
    assert.equal((await client.get('/api/_lib')).status, 404);
  });
});

// ── Errors and content negotiation ────────────────────────────────────────

test('wantsJson: Accept decides; with no preference the kind of request does', () => {
  const req = (headers = {}, extra = {}) => {
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return {
      originalUrl: '/x',
      get: (name) => lower[name.toLowerCase()],
      accepts: (types) => {
        const accept = lower.accept ?? '*/*';
        return types.find((t) => accept.includes(t === 'json' ? 'application/json' : 'text/html')) ?? (accept.includes('*/*') ? types[0] : false);
      },
      is: () => false,
      ...extra,
    };
  };
  assert.equal(wantsJson(req({ accept: 'application/json' })), true);
  assert.equal(wantsJson(req({ accept: 'text/html,application/xhtml+xml,*/*;q=0.8' }, { originalUrl: '/api/x' })), false, 'a browser opening an API URL still gets a page');
  assert.equal(wantsJson(req({}, { originalUrl: '/api/x' })), true);
  assert.equal(wantsJson(req({ accept: '*/*' }, { originalUrl: '/api' })), true);
  assert.equal(wantsJson(req({}, { originalUrl: '/about' })), false);
  assert.equal(wantsJson(req({}, { xhr: true })), true);
  assert.equal(wantsJson(req({}, { is: () => 'json' })), true);
  assert.equal(wantsJson(req({}, { originalUrl: '/apiary' })), false);
});

test('errors under /api are JSON even when the client sends no Accept header (curl)', async () => {
  await withApp({}, { dirs: { routes: 'routes' } }, async (client) => {
    const res = await client.get('/api/missing');
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type'), /json/);
    assert.equal(res.json.error, 'Not found');
    assert.ok(res.json.requestId);

    const page = await client.get('/missing');
    assert.match(page.headers.get('content-type'), /html/);

    const browser = await client.get('/api/missing', { headers: { accept: 'text/html' } });
    assert.match(browser.headers.get('content-type'), /html/);

    const body = await client.post('/missing', { json: { a: 1 } }); // a JSON call
    assert.match(body.headers.get('content-type'), /json/);
  });
});

test('views/404.eta and views/500.eta are used for their status; error.eta for the rest; requestId is passed', async () => {
  const files = {
    'routes/client/boom.js': "export default (router) => router.get('/', () => { throw new Error('boom'); });\n",
    'routes/client/teapot.js': "export default (router) => router.get('/', (req, res, next) => { const e = new Error('short and stout'); e.status = 418; next(e); });\n",
    'app/views/404.eta': 'LOST <%= it.status %> <%= it.requestId.length > 0 %>',
    'app/views/error.eta': 'GENERIC <%= it.status %> <%= it.message %>',
  };
  await withApp(files, { dirs: { routes: 'routes', views: 'app/views' } }, async (client) => {
    assert.equal((await client.get('/nowhere')).text, 'LOST 404 true');
    assert.match((await client.get('/teapot')).text, /^GENERIC 418 short and stout$/);
    assert.match((await client.get('/boom')).text, /^GENERIC 500 /);
  });
});

test('a broken error view falls back to the built-in page instead of failing twice', async () => {
  await withApp({ 'app/views/404.eta': '<%= it.nope.deeper %>' }, { dirs: { routes: 'routes', views: 'app/views' } }, async (client) => {
    const res = await client.get('/nowhere');
    assert.equal(res.status, 404);
    assert.match(res.text, /<h1>404<\/h1>/);
  });
});

// ── CORS ──────────────────────────────────────────────────────────────────

const API = { 'routes/api/data.js': "export default (router) => { router.get('/', (req, res) => res.json({ ok: true })); router.post('/', (req, res) => res.json({ posted: true })); };\n" };

test('cors is off by default: no headers are added', async () => {
  await withApp(API, { dirs: { routes: 'routes' } }, async (client) => {
    const res = await client.get('/api/data', { headers: { origin: 'https://app.example.com' } });
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });
});

test('cors answers a preflight for an allowed origin, and only for it', async () => {
  const config = { dirs: { routes: 'routes' }, security: { cors: { origin: ['https://app.example.com'], credentials: true } } };
  await withApp(API, config, async (client) => {
    const ok = await client.request('OPTIONS', '/api/data', { headers: { origin: 'https://app.example.com', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://app.example.com');
    assert.equal(ok.headers.get('access-control-allow-credentials'), 'true');
    assert.match(ok.headers.get('access-control-allow-headers'), /content-type/i);
    assert.match(ok.headers.get('vary'), /Origin/i);

    const other = await client.request('OPTIONS', '/api/data', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    assert.notEqual(other.headers.get('access-control-allow-origin'), 'https://evil.example');

    const real = await client.get('/api/data', { headers: { origin: 'https://app.example.com' } });
    assert.equal(real.headers.get('access-control-allow-origin'), 'https://app.example.com');
    assert.match(real.headers.get('access-control-expose-headers'), /x-request-id/);
  });
});

test('an origin allowed to call the API through cors may also pass the CSRF check; others may not', async () => {
  const config = { dirs: { routes: 'routes' }, security: { cors: { origin: ['https://app.example.com'] } } };
  await withApp(API, config, async (client) => {
    assert.equal((await client.post('/api/data', { json: {}, headers: { origin: 'https://app.example.com' } })).status, 200);
    assert.equal((await client.post('/api/data', { json: {}, headers: { origin: 'https://evil.example' } })).status, 403);
  });
});

test('cors paths limits it to some URL prefixes', async () => {
  const files = { ...API, 'routes/client/index.js': json('{}') };
  const config = { dirs: { routes: 'routes' }, security: { cors: { origin: '*', paths: ['/api'] } } };
  await withApp(files, config, async (client) => {
    assert.equal((await client.get('/api/data', { headers: { origin: 'https://x.example' } })).headers.get('access-control-allow-origin'), '*');
    assert.equal((await client.get('/', { headers: { origin: 'https://x.example' } })).headers.get('access-control-allow-origin'), null);
  });
});

test('unsafe cors settings are refused when the config is read', () => {
  const bad = (cors) => assert.throws(() => resolveConfig({ security: { cors } }), ConfigError);
  bad({ origin: '*', credentials: true });
  bad({ origin: true });
  bad({ origin: 'https://app.example.com/' });
  bad({ origin: 'app.example.com' });
  bad({ origin: [] });
  bad({ maxAge: -1 });
  bad({ paths: ['api'] });
  bad('yes');
  assert.equal(normalizeCors(false), null);
  assert.equal(normalizeCors(true).origin, '*');
  assert.doesNotThrow(() => resolveConfig({ security: { cors: { origin: [/\.example\.com$/, 'https://a.example'], credentials: true } } }));
});

// ── Cookies ───────────────────────────────────────────────────────────────

test('req.cookies is filled, and signed cookies round-trip when cookies.secret is set', async () => {
  const files = {
    'routes/api/c.js': `
      export default (router) => {
        router.get('/set', (req, res) => { res.cookie('plain', 'hello'); res.secureCookie('sid', 'abc123', { signed: true }); res.json({}); });
        router.get('/read', (req, res) => res.json({ plain: req.cookies.plain, signed: req.signedCookies.sid ?? null }));
      };
    `,
  };
  await withApp(files, { dirs: { routes: 'routes' }, cookies: { secret: 'a-long-enough-secret-value' } }, async (client) => {
    await client.get('/api/c/set');
    assert.deepEqual((await client.get('/api/c/read')).json, { plain: 'hello', signed: 'abc123' });

    // a tampered signature is not accepted: the value is `false` (absent would be undefined)
    client.cookies.set('sid', 's%3Aabc123.forged');
    assert.equal((await client.get('/api/c/read')).json.signed, false);
    client.cookies.delete('sid');
    assert.equal((await client.get('/api/c/read')).json.signed, null);
  });
});

test('signed cookies without a secret fail loudly instead of silently not signing', async () => {
  const files = { 'routes/api/c.js': "export default (router) => router.get('/', (req, res) => { res.cookie('a', 'b', { signed: true }); res.json({}); });\n" };
  await withApp(files, { dirs: { routes: 'routes' } }, async (client) => {
    assert.equal((await client.get('/api/c')).status, 500);
  });
});

test('cookies.secret is read from COOKIE_SECRET, and a weak one is refused', () => {
  process.env.COOKIE_SECRET = 'from-the-environment-0123456789';
  try {
    assert.equal(resolveConfig({}).cookies.secret, 'from-the-environment-0123456789');
  } finally {
    delete process.env.COOKIE_SECRET;
  }
  assert.throws(() => resolveConfig({ cookies: { secret: 'short' } }), ConfigError);
  assert.doesNotThrow(() => resolveConfig({ cookies: { secret: ['new-secret-0123456789', 'old-secret-0123456789'] } }));
});

// ── Static files ──────────────────────────────────────────────────────────

async function inProduction(fn) {
  const before = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = before;
  }
}

test('in production a file requested with a content hash is cached for a year, others for static.maxAge', async () => {
  await inProduction(() =>
    withApp({ 'app/public/app.css': 'body{}' }, { dirs: { routes: 'routes', public: 'app/public' } }, async (client) => {
      const hashed = await client.get('/app.css?v=3f2a9c1d7e');
      assert.equal(hashed.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      const plain = await client.get('/app.css');
      assert.equal(plain.headers.get('cache-control'), 'public, max-age=604800');
      const odd = await client.get('/app.css?v=1'); // not a hash: not trusted to be immutable
      assert.equal(odd.headers.get('cache-control'), 'public, max-age=604800');
    }),
  );
});

test('static.maxAge and static.versioned are configurable, and static: false serves nothing', async () => {
  await inProduction(async () => {
    await withApp({ 'app/public/a.txt': 'a' }, { dirs: { routes: 'routes', public: 'app/public' }, static: { maxAge: '1h', versioned: '30d' } }, async (client) => {
      assert.equal((await client.get('/a.txt')).headers.get('cache-control'), 'public, max-age=3600');
      assert.equal((await client.get('/a.txt?v=abcdef12')).headers.get('cache-control'), 'public, max-age=2592000, immutable');
    });
    await withApp({ 'app/public/a.txt': 'a' }, { dirs: { routes: 'routes', public: 'app/public' }, static: false }, async (client) => {
      assert.equal((await client.get('/a.txt')).status, 404);
    });
  });
});

test('in development static files are never cached', async () => {
  await withApp({ 'app/public/a.txt': 'a' }, { dirs: { routes: 'routes', public: 'app/public' } }, async (client) => {
    assert.match((await client.get('/a.txt?v=abcdef12')).headers.get('cache-control'), /max-age=0/);
  });
});

test('compression can be switched off', async () => {
  const big = 'x'.repeat(5000);
  const files = { 'routes/api/big.js': `export default (router) => router.get('/', (req, res) => res.json({ big: '${big}' }));\n` };
  await withApp(files, { dirs: { routes: 'routes' } }, async (client) => {
    assert.equal((await client.get('/api/big', { headers: { 'accept-encoding': 'gzip' } })).headers.get('content-encoding'), 'gzip');
  });
  await withApp(files, { dirs: { routes: 'routes' }, compression: false }, async (client) => {
    assert.equal((await client.get('/api/big', { headers: { 'accept-encoding': 'gzip' } })).headers.get('content-encoding'), null);
  });
});

// ── Server, config, helpers ───────────────────────────────────────────────

test('server timeouts from the config are applied to the HTTP server', async () => {
  const defaults = await build({});
  await defaults.start({ signals: false });
  assert.equal(defaults.server.keepAliveTimeout, 65_000);
  assert.equal(defaults.server.headersTimeout, 66_000);
  await defaults.stop();

  const custom = await build({ server: { keepAliveTimeout: 1000, headersTimeout: 2000, requestTimeout: 5000 } });
  await custom.start({ signals: false });
  assert.equal(custom.server.keepAliveTimeout, 1000);
  assert.equal(custom.server.headersTimeout, 2000);
  assert.equal(custom.server.requestTimeout, 5000);
  await custom.stop();
});

test('bad server, static and port settings are refused', () => {
  for (const config of [
    { server: { keepAliveTimeout: -1 } },
    { server: { keepAliveTimeout: 70_000, headersTimeout: 60_000 } },
    { server: { requestTimeout: 'soon' } },
    { static: { maxAge: 'forever' } },
    { port: 70_000 },
    { port: 'http' },
  ]) {
    assert.throws(() => resolveConfig(config), ConfigError, JSON.stringify(config));
  }
});

test('likely typos in the config are reported, unrelated custom keys are not', () => {
  const found = misspelledKeys({
    plugin: [],
    securty: {},
    security: { rateLimt: false, bodyLimit: '1mb' },
    myPlugin: { anything: true },
    health: { checks: { database: () => {} } },
    requestId: { pattern: /x/ },
  });
  assert.deepEqual(found, [
    { key: 'plugin', suggestion: 'plugins' },
    { key: 'securty', suggestion: 'security' },
    { key: 'security.rateLimt', suggestion: 'security.rateLimit' },
  ]);
  assert.deepEqual(resolveConfig({ plugin: [] }).warnings, ['Unknown config key "plugin": did you mean "plugins"?']);
  assert.deepEqual(resolveConfig({}).warnings, []);
});

test('the define helpers return what they are given', () => {
  const config = { port: 1 };
  const fn = () => {};
  assert.equal(defineConfig(config), config);
  assert.equal(defineRoute(fn), fn);
  assert.equal(definePlugin(fn), fn);
});

// ── Generators ────────────────────────────────────────────────────────────

test('white make: catch-all routes and middleware, and no way out of the project', () => {
  const p = tmpProject();
  const route = makeFiles('route', 'docs/[...slug]', {}, p.root);
  assert.deepEqual(route.created, ['server/routes/client/docs/[...slug].js', 'app/views/docs/slug.eta']);
  assert.equal(route.url, '/docs/*slug');
  assert.match(p.read('server/routes/client/docs/[...slug].js'), /slug: req\.params\.slug/);

  const mw = makeFiles('middleware', 'api/admin', {}, p.root);
  assert.deepEqual(mw.created, ['server/routes/api/admin/_middleware.js']);
  assert.throws(() => makeFiles('middleware', 'admin', {}, p.root), /starts with its group/);
  assert.throws(() => makeFiles('middleware', 'api/[...rest]', {}, p.root), /catch-all/);

  for (const bad of ['../escape', 'a/../b', '[...]', '[...a.b]', '/abs']) {
    assert.throws(() => makeFiles('route', bad, {}, p.root), /Invalid name/, bad);
  }
  assert.equal(p.exists('../escape.js'), false);
  p.cleanup();
});
