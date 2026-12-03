import cors from 'cors';
import { ConfigError } from '../core/white-error.js';

// Cross-origin requests (CORS), off by default.
//
//   security: { cors: { origin: ['https://app.example.com'], credentials: true } }
//
//   origin          '*' (default), an origin ('https://app.example.com'), a RegExp, a function
//                   (origin) => boolean, or an array of these. `true` is refused: it would answer
//                   every origin, with or without credentials.
//   methods         default GET, HEAD, PUT, PATCH, POST, DELETE
//   allowedHeaders  default: whatever the preflight asks for
//   exposedHeaders  the request id header is always added, so a browser client can report it
//   credentials     send cookies cross-origin. Never together with origin '*'.
//   maxAge          seconds a browser may cache a preflight (default 600)
//   paths           limit CORS to these URL prefixes, e.g. ['/api']; default: every URL
//
// Origins listed as strings are also trusted by the CSRF origin check (security.origin), so a
// browser app you allowed to *call* your API is not blocked from *posting* to it.

const isPlain = (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const METHODS = ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE'];

function checkOrigin(entry, problems) {
  if (entry === '*' || entry instanceof RegExp || typeof entry === 'function') return;
  if (typeof entry !== 'string') {
    problems.push('cors.origin entries must be strings, RegExps or functions');
    return;
  }
  let origin;
  try {
    origin = new URL(entry).origin;
  } catch {
    origin = null;
  }
  if (origin !== entry) problems.push(`cors.origin "${entry}" is not an origin: write it like "https://app.example.com" (scheme and host, no path, no trailing slash)`);
}

// Returns null when CORS is off, otherwise the validated options. Throws ConfigError.
export function normalizeCors(raw) {
  if (!raw) return null;
  if (raw !== true && !isPlain(raw)) throw new ConfigError('Invalid security.cors: use false, true or an object');
  const options = { origin: '*', methods: METHODS, credentials: false, maxAge: 600, paths: null, ...(raw === true ? {} : raw) };
  const problems = [];

  if (options.origin === true) {
    problems.push('cors.origin: true answers every origin. Use \'*\' for a public API, or list the origins that may call you');
  } else {
    const list = [].concat(options.origin);
    if (!list.length) problems.push('cors.origin must not be an empty list');
    for (const entry of list) checkOrigin(entry, problems);
    if (options.credentials && list.includes('*')) problems.push("cors.credentials cannot be combined with origin '*': list the origins that may send cookies");
  }
  if (!Array.isArray(options.methods) || !options.methods.every((m) => typeof m === 'string')) problems.push('cors.methods must be an array of method names');
  if (!Number.isInteger(options.maxAge) || options.maxAge < 0) problems.push('cors.maxAge must be a number of seconds');
  if (options.paths !== null && (!Array.isArray(options.paths) || !options.paths.every((p) => typeof p === 'string' && p.startsWith('/')))) {
    problems.push('cors.paths must be an array of URL prefixes such as ["/api"]');
  }
  if (problems.length) throw new ConfigError(`Invalid security.cors:\n  - ${problems.join('\n  - ')}`);
  return options;
}

// Origins written as plain strings: they are trusted by the CSRF origin check too
export function corsOrigins(raw) {
  const options = normalizeCors(raw);
  return options ? [].concat(options.origin).filter((o) => typeof o === 'string' && o !== '*') : [];
}

export function corsMiddleware({ security, requestId }) {
  const options = normalizeCors(security.cors);
  if (!options) return [];
  const handler = cors({
    origin: options.origin,
    methods: options.methods,
    allowedHeaders: options.allowedHeaders,
    exposedHeaders: [...new Set([...(options.exposedHeaders ?? []), requestId?.header ?? 'x-request-id'])],
    credentials: options.credentials,
    maxAge: options.maxAge,
    optionsSuccessStatus: 204,
  });
  return options.paths ? options.paths.map((p) => [p, handler]) : [handler];
}
