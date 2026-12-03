# White.js

A thin web framework built on Express 5, made for sites and services that talk to each other: signed calls between servers, peers, events and health checks are built in.

## Requirements

- Node.js 20.12 or newer
- Git, to install examples

## Run a project

Install White.js in your application and add these scripts to `package.json`:

```json
{
  "scripts": {
    "start": "white run",
    "dev": "white run dev"
  }
}
```

Then run `npm run dev` for development or `npm start` for production.

## Install an example

```sh
npx white-js install example:site
```

The wizard asks for a folder, whether to install dependencies and whether to create a git repository, then shows live progress. Existing directories are never overwritten.

Skip the questions with arguments:

```sh
white install example:site my-site --yes          # defaults, no questions
white install example:site my-site --no-install   # only download
white install example:site my-site --git          # also run git init
```

Without a terminal (CI, pipes) the installer prints plain lines and uses the defaults. Set `NO_COLOR=1` to disable colors or `WHITE_NO_ANIMATION=1` to disable decorative animation.

## CLI

The package exposes two binaries, `white` and `white-js`, both pointing at `bin/white.js`.

| Command | What it does |
| --- | --- |
| `white run` | start the site |
| `white run dev` | start with restart on changes |
| `white install example:<name> [folder]` | create a project from an example |
| `white plugin add <name...>` | install and enable plugins |
| `white plugin remove <name...>` | remove plugins |
| `white routes` | list every route and the file it comes from |
| `white make route <path> [--api] [--no-view]` | create a route and its view |
| `white make middleware <folder>` | create a `_middleware.js` for `api/...` or `client/...` |
| `white make plugin <name>` | create a local plugin and register it |
| `white mesh status` | check that every peer answers and accepts our signature |
| `white mesh keygen` | print a new random secret for a service link |
| `white doctor [--deep] [--json] [--strict]` | diagnose the project without changing it |
| `white migrate [name@version]` | move to another protocol generation ([docs](docs/migrations.md)) |
| `white protocol list \| info <name>` | show the protocol registry ([docs](docs/protocols.md)) |

## Development

### Live reload

`white run dev` refreshes the browser by itself:

- a changed view reloads the page;
- a changed `.css` file in `public/` is swapped in place, so scroll position and page state stay;
- a changed server file restarts the server, and the open page reloads once it is back.

It is active only in `white run dev`. Turn it off with `dev: { reload: false }` in `white.config.js`.

### Generators

```sh
white make route about                 # server/routes/client/about.js + app/views/about.eta
white make route "blog/[slug]"         # GET /blog/:slug, with req.params.slug passed to the view
white make route "docs/[...path]"      # GET /docs/*path, req.params.path is an array
white make route status --api          # server/routes/api/status.js, answers JSON
white make middleware api/admin        # server/routes/api/admin/_middleware.js, runs before every route below it
white make plugin analytics            # server/plugins/analytics.js, added to white.config.js
```

Existing files are never overwritten.

### `white routes` and `white doctor`

`white routes` prints every method, URL and source file, including routes of nested routers.

`white doctor` is a read-only diagnosis. It checks the Node version, `package.json`, the config, the folders, the layout of the route files (unknown groups, bad parameter names, conflicts), how every plugin resolves, the protocol generations in use ([Protocols](docs/protocols.md)) and whether the port is free. **It does not run your plugins or routes**; add `--deep` to load the whole app as `white run` would, which does run them.

Findings have four severities: info, warning, error and critical (a security problem). Exit code: `0` nothing worse than warnings, `1` errors, `2` critical security problems. `--strict` makes warnings exit with 1, and `--json` prints the result for CI.

## Helpers

### Templates

Available in every view as `it.w.*`. `it.path` is the current URL path.

| Helper | Example | Result |
| --- | --- | --- |
| `date(value, options?)` | `it.w.date(post.date)` | `November 16, 2026` |
| `number(value, options?)` | `it.w.number(1234.5)` | `1,234.5` |
| `truncate(text, length?, tail?)` | `it.w.truncate(post.body, 140)` | cut at a word |
| `classes(...parts)` | `it.w.classes('btn', { 'btn--big': big })` | `btn btn--big` |
| `active(current, href, { exact }?)` | `it.w.active(it.path, '/blog')` | `true` on `/blog/post` |
| `slug(text)` | `it.w.slug('Crème brûlée')` | `creme-brulee` |
| `json`, `url`, `asset` | see the example site | safe embedding, safe links, cache busting |

`date` and `number` follow `locale` in `white.config.js` (default `'en'`).

### Cache

```js
export default (router, ctx) => {
  router.get('/', async (req, res) => {
    // runs once even when many requests arrive together; a failure is not cached
    const posts = await ctx.cache.wrap('posts', () => db.posts(), '30s');
    res.json(posts);
  });
};
```

`ctx.cache` is shared by all routes and plugins. For a separate cache use `createCache({ ttl: '5m', max: 500 })`. It has `get`, `set`, `has`, `delete`, `clear`, `wrap` and `size`; the least recently used entry goes first. Durations are milliseconds or strings such as `'30s'`, `'5m'`, `'1h'`, `'2d'`.

`cacheControl('1h')` is a route middleware that sets `Cache-Control` for browsers and CDNs; `cacheControl(0)` sends `no-store`.

### Environment

```js
import { defineEnv } from 'white-js';

export const env = defineEnv({
  PORT: 'port',
  DATABASE_URL: 'url',
  DEBUG: { type: 'boolean', default: false },
  LEVEL: ['debug', 'info', 'warn'],              // one of
  SENTRY_DSN: { type: 'url', optional: true },
});
```

Types: `string` (default), `number`, `integer`, `port`, `boolean`, `url`. Every problem is reported at once, and the result is frozen.

### Start-up, shutdown and cleanup

```js
export default (app, ctx) => {
  const db = connect();
  ctx.onClose(() => db.end(), { name: 'database' });   // runs on shutdown, and if start-up fails
};
```

- If anything fails while the app is being built (a plugin throws, a route file is invalid, a protocol is blocked), the `onClose` handlers of everything that was already set up run **in reverse order** and the original error is thrown. A failed start leaves no open connections.
- On `SIGTERM` or `SIGINT` the server stops accepting requests, `/ready` answers 503, running requests finish, the handlers run (last registered first, one failing does not stop the others) and the process exits with 0. A second signal during shutdown is ignored.
- `shutdownTimeout` (10 seconds) limits the **whole** shutdown, handlers included. When it runs out the remaining connections are closed, the log names the handlers that did not finish, and the exit code is 1.
- `start()` can be called repeatedly (you get the same server); after `stop()` it rejects. A port that is taken rejects with `PortInUseError`.

Programmatic use (`createApp` returns `{ app, ctx, start, stop, state }`) and the full state machine are in [docs/lifecycle.md](docs/lifecycle.md).

## Services

White.js can connect servers into one system: a site and its API, several back-end services, or separate sites that share data. Turn it on with `mesh` in `white.config.js`. Without it nothing below is active and nothing in your app changes.

```js
// web/white.config.js
export default {
  mesh: {
    name: 'web',                                   // this service
    peers: {
      billing: {
        url: process.env.BILLING_URL,              // 'http://billing:3000'
        secret: process.env.BILLING_SECRET,        // `white mesh keygen`
        required: true,                            // /ready fails while billing is down
      },
    },
  },
};
```

```js
// billing/white.config.js: the same link seen from the other side, with the same secret
export default {
  mesh: {
    name: 'billing',
    peers: { web: { url: process.env.WEB_URL, secret: process.env.BILLING_SECRET } },
  },
};
```

The name a service gives itself must be the name its peers use for it. A mismatch shows up as a rejected signature in `white mesh status`.

### Calling another service

```js
export default (router, ctx) => {
  router.get('/invoices', async (req, res) => {
    const billing = ctx.mesh.peer('billing');
    const invoices = await billing.json('GET', '/api/internal/invoices', { query: { page: 1 } });
    res.json(invoices);
  });
};
```

| Call | Result |
| --- | --- |
| `peer.get/post/put/patch/delete/head(path, options)` | `{ status, ok, headers, text, json, attempts, ms }` for any answer from the service |
| `peer.json(method, path, options)` | the parsed JSON body, or an `UpstreamError` when the answer is not 2xx |

Options: `json`, `form`, `body`, `query`, `headers`, `timeout`, `retries`, `idempotent`, `retryStatus`, `signal`.

- **Signed.** Every request carries an HMAC-SHA256 signature over the method, path and query, body hash, time, a one-time nonce, the caller and the receiver. The secret is never sent. Changing anything, replaying a request, or sending it to another service fails.
- **Request id.** The id of the request being handled goes along automatically, so one user action can be followed through the logs of every service.
- **Retries.** `GET`, `HEAD`, `PUT`, `DELETE` and `OPTIONS` are retried (exponential backoff with jitter, `Retry-After` respected) on network errors and 408, 429, 502, 503, 504. Other methods are retried only with `idempotent: true`. Every attempt gets a new signature.
- **Timeouts and errors.** The default timeout is 5 seconds. A service that cannot be reached, times out, or has an open circuit throws an `UpstreamError` (502, 503 or 504), which a route that does not catch it turns into that status.
- **Circuit breaker.** After 5 failures in a row (network errors, timeouts, 5xx) calls to that peer fail at once for 30 seconds, then one probe is let through. Tune with `breaker: { threshold, cooldown }` or turn off with `breaker: false`.
- Redirects are never followed, paths cannot leave the peer's address, and responses over 5 MB are refused (`maxResponse`).

Defaults for all peers go next to `name` (`timeout`, `retries`, `retryDelay`, `breaker`) and can be overridden per peer.

### Receiving calls

URLs under `/internal` and `/api/internal` (the `protect` list) accept only signed requests from known services. A file `server/routes/api/internal/invoices.js` is therefore reachable by your other services and by nobody else:

```js
export default (router, ctx) => {
  router.get('/', (req, res) => {
    res.json(db.invoices({ for: req.service.name })); // req.service.name is the verified caller
  });

  // limit one route to some services
  router.delete('/:id', ctx.mesh.auth({ allow: ['admin'] }), handler);
};
```

Outside the protected prefixes, use `ctx.mesh.auth()` (or `serviceAuth()` from `white-js`) on any route. Unknown callers, bad signatures, old timestamps (`skew`, 60 seconds) and replayed requests all get the same `401`; the real reason is in the log. Repeated failures from one address are answered with `429`. Signed requests skip the normal rate limit, since they are authenticated instead.

Signed requests must have no body or a JSON or form body (the signature covers the exact bytes). A caller must be a peer or listed in `accept`.

Signatures prove who is calling and that nothing changed; they do not hide the content. Use https between servers that do not share a private network. Replay protection is kept in memory of each instance; with several instances of one service, pass `nonces` (an object with `claim(key, ttlMs) -> boolean`, for example on Redis `SET NX PX`).

### Events

```js
// billing: react to events from other services
ctx.mesh.on('user.created', async (event) => {
  await createAccount(event.data.id);       // event: { id, type, data, from, at }
});
ctx.mesh.on('user.*', handler);              // prefix; '*' matches everything

// users: tell the others
const result = await ctx.mesh.emit('user.created', { id: 7 });
// { id, delivered: ['billing'], failed: [] }
```

`emit` goes to every peer (or `{ to: ['billing'] }`; a peer with `events: false` is skipped) and is retried. A handler that throws makes the sender retry, and a delivered event id is remembered for an hour, so each handler runs once per event. `{ wait: false }` returns immediately. There is no stored queue: an event is lost if the sender dies before delivery, so for data that must not be lost write it to your database first and send the event after.

### Health, discovery and status

- `ctx.mesh.status()` pings every peer: `[{ name, ok, ms, version, breaker, error }]`.
- Peers with `required: true` are part of `/ready`, so an instance without a needed service leaves the load balancer. `/health` stays independent of peers.
- Every service answers (to known services only) at `/_white/ping` and `/_white/manifest`, which lists its routes, event patterns, version and the `meta` you set.
- `ctx.mesh.addPeer(name, { url, secret })`, `removePeer(name)` and `setPeerUrl(name, url)` change peers at runtime, for example from a service registry.
- `white mesh status` does the ping from the command line and exits with 1 when a peer is down.

### Standalone client

Code that is not a route (a worker, a script) can use the same client:

```js
import { createClient } from 'white-js';
const billing = createClient({ name: 'billing', from: 'worker', url: process.env.BILLING_URL, secret: process.env.BILLING_SECRET });
```

## Testing

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestClient } from 'white-js/test';

test('status', async () => {
  const client = await createTestClient();          // runs on a free port, logging off
  const res = await client.get('/api/status');
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  await client.close();
});
```

`get`, `post`, `put`, `patch` and `delete` take `{ json, form, body, headers }` and return `{ status, headers, text, json, location }`. Redirects are not followed, so you can assert on them, and cookies are kept between calls. 
To test services that call each other, start them together in one process. Links are two-way and get random secrets:

```js
import { createTestCluster } from 'white-js/test';

const cluster = await createTestCluster({
  web:     { config: { dirs: { routes: 'test/web/routes' } }, peers: ['billing'] },
  billing: { config: { dirs: { routes: 'test/billing/routes' } } },
});
const res = await cluster.services.web.get('/invoices');   // goes through the real mesh
await cluster.close();
```

Run the library's own tests with `npm test`.

## Responses and errors

Errors thrown in a route (`throw new NotFoundError()`, any `HttpError`, or an unexpected exception) become JSON or an HTML page, depending on who is asking:

1. an explicit `Accept` header decides (a browser asks for `text/html`, an API client for `application/json`);
2. with no preference (no header, or `*/*`, which is what `curl` and `fetch()` send) the request decides: anything under `/api`, a request with `X-Requested-With: XMLHttpRequest`, or a request with a JSON body gets JSON. `req.wantsJson` tells your own code the same.

JSON errors look like `{ "error": "Not found", "requestId": "…" }` (plus `details` for validation errors). HTML errors use `views/<status>.eta` (`404.eta`, `500.eta`), then `views/error.eta`, then a built-in page. The views receive `{ status, message, requestId }`. A view that fails to render falls back to the built-in page, so one error never turns into another. In production the message of a 5xx is always `Internal error`.

## Cookies

`req.cookies` is always available. Set `cookies.secret` (or the `COOKIE_SECRET` environment variable; at least 16 characters) to sign cookies:

```js
res.secureCookie('sid', id, { signed: true, maxAge: 7 * 86_400_000 });  // httpOnly, sameSite=lax, secure in production
const sid = req.signedCookies.sid;     // the value; false when the signature does not match; undefined when absent
```

A list of secrets rotates them: the first signs, all of them verify. `signed: true` without a secret throws instead of silently setting an unsigned cookie.

## Static files and caching

Files in `app/public` are served with compression and caching. `it.w.asset('/css/app.css')` adds a content hash (`/css/app.css?v=3f2a9c1d7e`); in production a file requested **with** such a hash is sent as `Cache-Control: public, max-age=31536000, immutable`, since its URL changes whenever its content does. Other files use `static.maxAge`. In development nothing is cached.

```js
export default {
  static: { maxAge: '7d', versioned: '365d' },   // false: serve no static files
  compression: true,                              // false: off (a CDN or proxy compresses); an object goes to the middleware
};
```

## Behind a load balancer

Node closes an idle keep-alive connection after 5 seconds, but most load balancers (AWS ALB, nginx upstreams, Cloudflare) keep them for 60 seconds. The balancer then sends a request over a connection that is just being closed and the client sees a sporadic 502. White.js therefore starts with `keepAliveTimeout: 65000` and `headersTimeout: 66000`, and lets you set all three server timeouts:

```js
export default {
  server: { keepAliveTimeout: 65_000, headersTimeout: 66_000, requestTimeout: 30_000 },  // ms; null keeps Node's value
};
```

`headersTimeout` must be larger than `keepAliveTimeout`.

## TypeScript and editor support

The package ships type declarations; nothing needs to be installed except `@types/express` in a TypeScript project. Plain JavaScript gets completion and checking too:

```js
// white.config.js
import { defineConfig } from 'white-js';
export default defineConfig({ security: { cors: { origin: ['https://app.example.com'] } } });

// server/routes/api/users.js
import { defineRoute } from 'white-js';
export default defineRoute((router, ctx) => {
  router.get('/', (req, res) => res.json({ total: ctx.cache.size }));   // router, ctx, req and res are all typed
});
```

`definePlugin` does the same for plugins, and `white-js/test` is typed as well. The helpers return their argument unchanged; they only exist for the editor.

## Configuration mistakes

A misspelled setting would be ignored and the default used instead, which is hard to notice. A key that is one or two letters away from a real one is reported at start-up and by `white doctor`: `Unknown config key "plugin": did you mean "plugins"?`. Other unknown keys are left alone, because plugins may read their own settings from the config. Invalid values (a port out of range, `static.maxAge: 'forever'`, a `cookies.secret` that is too short) stop the start-up with every problem listed at once.

## Security settings

### `trustProxy`

Express believes `X-Forwarded-For` and `X-Forwarded-Proto` only from proxies you trust. The default trusts nobody, so a client cannot forge its address.

```js
export default {
  trustProxy: 1,                       // one reverse proxy in front of the app
  // trustProxy: ['10.0.0.0/8', 'loopback'],   // or name the proxies
};
```

`trustProxy: true` is refused at start-up, because it would trust every header from every client. Accepted: a hop count, addresses or subnets, the keywords `loopback`, `linklocal`, `uniquelocal`, `{ hops }`, `{ proxies }`, or a function.

### Cross-origin requests (CORS)

Off by default. A browser app on another origin needs it to call your API:

```js
export default {
  security: {
    cors: {
      origin: ['https://app.example.com', /\.example\.com$/],   // '*' (default), origins, RegExps, a function, or a list
      credentials: true,                                       // cookies cross-origin; never together with origin '*'
      paths: ['/api'],                                         // optional: only these URL prefixes
      // methods, allowedHeaders, exposedHeaders, maxAge
    },
  },
};
```

`cors: true` is the same as `{ origin: '*' }`, which is right for a public API without cookies. Unsafe settings are refused when the config is read: `credentials` with `'*'`, `origin: true` (it would answer every origin), and origins that are not written as `https://host` (no path, no trailing slash). Preflight requests are answered before the rate limiter and the CSRF check, so they never count against a client. `x-request-id` is always exposed, so a browser client can quote it in a bug report. Origins you list as strings are also trusted by the CSRF origin check, so an app you allowed to call the API can also post to it.

### Request ids

Every request gets an id (`req.id`, the `x-request-id` response header, `reqId` in log lines), and calls to other services carry it. Who may choose the id is a setting:

```js
export default {
  requestId: {
    accept: 'trusted',      // 'trusted' (default) | 'never' | 'always'
    header: 'x-request-id',
    // pattern: /^[\w.-]{8,64}$/,
    // generate: (req) => crypto.randomUUID(),
  },
};
```

With `trusted`, an incoming id is used only when the connection comes from a trusted proxy (see `trustProxy`); otherwise a UUID is generated. An id that is not 8-64 characters of `A-Z a-z 0-9 _ . -` is always replaced. Signed calls from a known service continue the caller's id (unless `accept` is `'never'`), so one id follows an action through the whole chain.

## Routes and plugins

The rules for route files (groups, `[param]` and `[...rest]` syntax, priority, folder middleware, nested routers) are in [docs/routing.md](docs/routing.md). In short: `routes/api/` and `routes/client/` are the only groups, `/profile` is always tried before `/:id` and `/:id` before `/*rest`, and unknown folders, bad parameter names and two files for one URL are reported at start-up and by `white doctor`.

```js
// server/routes/api/items.js: export the method, no router needed
export const GET = async (req, res) => res.json(await req.ctx.cache.wrap('items', loadItems, '30s'));
export const POST = [validate({ body: schema }), (req, res) => res.status(201).json(create(req.valid.body))];
```

```js
// server/routes/api/admin/_middleware.js: runs before every route in this folder and below it
export default (router, ctx) => {
  router.use((req, res, next) => (isAdmin(req) ? next() : next(new ForbiddenError())));
};
```

Files and folders starting with `_` are never routes, so helpers can sit next to the routes that use them.

Every request has `req.id`, `req.log`, `req.ctx` (the same `ctx` routes receive), `req.cookies`, `req.signedCookies` and `req.wantsJson`.

Plugins are found relative to **your project**, never relative to White.js: npm packages (CommonJS or ESM-only, honouring `exports` and the `import`/`require` conditions), and relative or absolute paths. See [docs/plugins.md](docs/plugins.md).

## Protocols and migrations

White.js versions the *contracts between components* separately from the framework and from libraries: `meta@3.0` is neither `white-js@0.4.0` nor `white-auth@2.4.0`. One app can run libraries on different generations of a protocol side by side, learns about deprecations early, and moves to a new generation in a separate, reviewable, reversible step.

| Document | For |
| --- | --- |
| [docs/protocols.md](docs/protocols.md) | versioning rules, manifests, statuses, how compatibility is decided, security |
| [docs/migrations.md](docs/migrations.md) | `white migrate`: analysis, automatic and manual modes, safety guarantees, recovery |
| [docs/library-authors.md](docs/library-authors.md) | declaring protocols in a library, supporting several generations, writing a migration |

```text
$ white doctor
  Protocol Compatibility
  META
    meta@3.0      CURRENT
    meta@2.0      DEPRECATED
  Detected:
    2 libraries use a legacy protocol.
  Recommendations:
    white-auth   → meta@3.0
  Migration available:
    1 automatic
    0 manual
  Status: WARNING

$ white migrate meta@3.0 --analyze     # read-only plan with diffs
$ white migrate meta@3.0               # asks, backs up, applies, verifies, or restores
$ white migrate meta@3.0 --manual      # a step-by-step guide instead
```

Inside the app: `ctx.protocols` (read-only) exposes the registry and the compatibility report, and `ctx.protocols.for('white-auth').version('meta')` returns the generation a library uses, fixed for the life of the process.

## Project layout

```
bin/white.js        CLI entry point (the "bin" field in package.json)
src/
  index.js          public API (index.d.ts: its types, test.d.ts: the types of white-js/test)
  core/             app, lifecycle, resources, config, errors, define helpers, proxy, request id, route scanner, plugin resolver and loader, logger
  protocols/        registry, manifests, compatibility engine, project scanner
  migrations/       migration engine, ledger, journal and backups, diffs, authoring kit
  doctor/           read-only project diagnosis
  http/             security, cors, content negotiation, views, helpers, validation, built-in error page
  mesh/             service-to-service: signing, client, circuit breaker, auth, events, peers
  cli/              command router, commands (run, install, plugin, routes, make, mesh, doctor, migrate, protocol), config editing
  dev/              live reload
  utils/            cache, duration
  test.js           createTestClient ("white-js/test")
  ui/               terminal UI, no dependencies
    core/           ansi, easing, Live renderer, key input, theme
    components/     spinner, progress bar, gradient, logo
    prompts/        text, select, confirm
    tasks.js        live checklist with progress
    session.js      intro, outro, log, note
```

## Terminal UI

`src/ui` is a small set of components built for the installer and the startup banner. Animations are time-based, redraw one block in place with a single write per frame (wrapped in synchronized output) and skip frames that did not change. The progress bar has 1/8-cell resolution and eases toward its target, so it never jumps.
