import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { ConfigError } from './white-error.js';
import { normalizeTrustProxy } from './proxy.js';
import { normalizeRequestId } from './request-id.js';
import { normalizeCors } from '../http/cors.js';
import { duration } from '../utils/duration.js';

export { ConfigError };

// Defaults: a site's white.config.js only needs to contain what it changes
export const defaults = {
  port: null, // PORT env variable, otherwise 3000
  host: null, // address to listen on; null: all interfaces
  locale: 'en', // used by it.w.date() and it.w.number()
  dev: { reload: true }, // refresh the browser when views, styles or server files change
  shutdownTimeout: 10_000, // ms for the WHOLE shutdown: running requests and onClose handlers
  trustProxy: false, // behind a proxy: a hop count (1), subnets ('10.0.0.0/8') or 'loopback'; `true` is refused
  requestId: { header: 'x-request-id', accept: 'trusted' }, // who may choose request ids, see the README
  protocols: { enforce: 'error', allow: [], block: [], definitions: [] }, // protocol compatibility, see docs/protocols.md
  dirs: {
    routes: 'server/routes',
    views: 'app/views',
    public: 'app/public',
    meta: 'server/meta',
    migrations: 'server/migrations', // your own protocol migrations, see docs/migrations.md
  },
  view: { engine: 'eta' },
  cookies: { secret: null }, // signs cookies and fills req.signedCookies; COOKIE_SECRET env variable by default
  static: { maxAge: '7d', versioned: '365d' }, // files in dirs.public; `versioned` is for URLs with ?v= (it.w.asset). false disables
  compression: true, // false disables; an object is passed to the compression middleware
  server: { keepAliveTimeout: 65_000, headersTimeout: 66_000, requestTimeout: null }, // Node HTTP server timeouts (ms), see the README
  log: { level: null }, // LOG_LEVEL env variable, otherwise "info"
  env: { required: [] }, // variables that must exist, checked at startup
  health: { path: '/health', readyPath: '/ready', checks: {} }, // false disables
  security: {
    helmet: true, // false disables security headers; an object is passed to helmet
    csp: true, // true: defaults + per-request nonce; false: off; object: directives
    bodyLimit: '100kb',
    rateLimit: { windowMs: 60_000, limit: 300, api: { limit: 60 } }, // false disables
    origin: { allowed: [] }, // CSRF origin check; false disables
    cors: false, // cross-origin requests: true, or { origin, credentials, ... }, see the README
  },
  mesh: false, // service-to-service infrastructure, see the README ("Services"); an object enables it
  plugins: [],
};

const isPlain = (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

function merge(base, over) {
  const out = { ...base };
  for (const [key, value] of Object.entries(over ?? {})) {
    out[key] = isPlain(base[key]) && isPlain(value) ? merge(base[key], value) : value;
  }
  return out;
}

const ENFORCE = ['error', 'critical', 'off'];

const safeDuration = (value) => {
  try {
    duration(value);
    return true;
  } catch {
    return false;
  }
};

// Closest known name, for "did you mean". Only close matches are reported, because a plugin may
// legitimately read its own keys from the config.
function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}

const OPEN = new Set(['health.checks']); // maps with keys chosen by the user
const EXTRA = { requestId: ['pattern', 'generate'] }; // valid keys that have no default

export function misspelledKeys(user, base = defaults, prefix = '') {
  const found = [];
  for (const key of Object.keys(user ?? {})) {
    const known = [...Object.keys(base), ...(EXTRA[prefix.slice(0, -1)] ?? [])];
    if (known.includes(key)) {
      if (isPlain(base[key]) && isPlain(user[key]) && !OPEN.has(prefix + key)) found.push(...misspelledKeys(user[key], base[key], prefix + key + '.'));
      continue;
    }
    const limit = key.length >= 5 ? 2 : key.length >= 3 ? 1 : 0;
    const best = known.map((name) => [name, distance(key.toLowerCase(), name.toLowerCase())]).sort((a, b) => a[1] - b[1])[0];
    if (best && best[1] <= limit) found.push({ key: prefix + key, suggestion: prefix + best[0] });
  }
  return found;
}

// Rejects settings that would silently do the wrong thing
function validate(config) {
  const problems = [];
  if (!Number.isFinite(config.shutdownTimeout) || config.shutdownTimeout <= 0) problems.push('shutdownTimeout must be a positive number of milliseconds');
  if (!ENFORCE.includes(config.protocols?.enforce)) problems.push(`protocols.enforce must be one of: ${ENFORCE.join(', ')}`);
  for (const key of ['allow', 'block', 'definitions']) {
    if (!Array.isArray(config.protocols?.[key])) problems.push(`protocols.${key} must be an array`);
  }
  for (const entry of config.protocols?.allow ?? []) {
    if (typeof entry?.protocol !== 'string' || typeof entry?.reason !== 'string' || !entry.reason.trim()) {
      problems.push('every protocols.allow entry needs "protocol" (e.g. "meta@2.0") and a written "reason"');
    } else if (entry.until !== undefined && Number.isNaN(Date.parse(entry.until))) {
      problems.push(`protocols.allow "${entry.protocol}": "until" must be a date such as 2027-01-31`);
    }
  }
  if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) problems.push('port must be an integer between 0 and 65535');
  if (config.cookies?.secret != null) {
    const secrets = [].concat(config.cookies.secret);
    if (!secrets.length || !secrets.every((x) => typeof x === 'string' && x.length >= 16)) problems.push('cookies.secret must be a string of at least 16 characters (or a list of them, newest first)');
  }
  if (config.static !== false) {
    for (const key of ['maxAge', 'versioned']) {
      if (!safeDuration(config.static?.[key])) problems.push(`static.${key} must be a duration: milliseconds, or a string such as '30m', '7d', '52w'`);
    }
  }
  const timeouts = config.server ?? {};
  for (const key of ['keepAliveTimeout', 'headersTimeout', 'requestTimeout']) {
    const v = timeouts[key];
    if (v !== null && v !== undefined && (!Number.isFinite(v) || v < 0)) problems.push(`server.${key} must be a number of milliseconds (0 disables it) or null`);
  }
  if (Number.isFinite(timeouts.keepAliveTimeout) && Number.isFinite(timeouts.headersTimeout) && timeouts.headersTimeout <= timeouts.keepAliveTimeout && timeouts.headersTimeout !== 0) {
    problems.push('server.headersTimeout must be larger than server.keepAliveTimeout');
  }
  if (problems.length) throw new ConfigError(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
}

export function resolveConfig(user = {}) {
  const config = merge(defaults, user);
  config.port ??= Number(process.env.PORT) || 3000;
  if (config.cookies && config.cookies.secret == null && process.env.COOKIE_SECRET) config.cookies = { ...config.cookies, secret: process.env.COOKIE_SECRET };
  normalizeTrustProxy(config.trustProxy); // throws ConfigError when unsafe or malformed
  normalizeRequestId(config.requestId);
  normalizeCors(config.security?.cors); // throws ConfigError
  validate(config);
  // Likely typos such as `plugin` or `securty`: not an error (a plugin may own that key), but reported
  Object.defineProperty(config, 'warnings', {
    value: misspelledKeys(user).map((m) => `Unknown config key "${m.key}": did you mean "${m.suggestion}"?`),
    enumerable: false,
  });
  return config;
}

// Loads .env into process.env (existing variables are not overwritten)
export function loadEnv(root) {
  const file = path.join(root, '.env');
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

export function assertEnv(required = []) {
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length) {
    throw new ConfigError(`Missing required environment variables: ${missing.join(', ')}`);
  }
}

// Reads .env and white.config.js from the project root; both are optional
export async function loadConfig(root = process.cwd()) {
  loadEnv(root);
  const file = path.join(root, 'white.config.js');
  const user = fs.existsSync(file) ? (await import(pathToFileURL(file).href)).default : {};
  const config = resolveConfig(user);
  assertEnv(config.env?.required);
  return config;
}
