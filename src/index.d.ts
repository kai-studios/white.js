// Type declarations for white-js.
//
// They work for plain JavaScript too: editors use them for completion and checking when a file
// says  /** @type {import('white-js').RouteFunction} */  or uses defineConfig / defineRoute /
// definePlugin. For TypeScript projects install the Express types:  npm i -D @types/express
import type { Express, Router, Request, Response, NextFunction, RequestHandler, CookieOptions } from 'express';
import type { Server } from 'node:http';
import type { Logger } from 'pino';

// ── Express additions ────────────────────────────────────────────────────

declare module 'express-serve-static-core' {
  interface Request {
    /** Unique id of this request; also sent as the x-request-id header and in every log line. */
    id: string;
    /** Logger with the request id attached. */
    log: Logger;
    /** The app context (the same object routes and plugins receive). */
    ctx: Context;
    /** Does this client expect JSON rather than HTML? (Accept header, /api, XHR, JSON body.) */
    readonly wantsJson: boolean;
    /** Parsed values after validate(): req.valid.body, req.valid.query, req.valid.params. */
    valid?: { params?: any; query?: any; body?: any };
    /** The verified calling service, on routes protected by the mesh. */
    service?: { name: string };
  }
  interface Response {
    /** res.cookie() with httpOnly, sameSite=lax and secure (in production) as the defaults. */
    secureCookie(name: string, value: string, options?: CookieOptions): this;
  }
}

// ── Configuration ────────────────────────────────────────────────────────

/** Milliseconds, or a string such as '500ms', '30s', '5m', '1h', '7d', '2w'. */
export type Duration = number | string;

export interface CorsOptions {
  /** '*' (default), an origin such as 'https://app.example.com', a RegExp, a function, or a list of these. `true` is refused. */
  origin?: string | RegExp | ((origin: string | undefined) => boolean) | Array<string | RegExp>;
  methods?: string[];
  /** Default: whatever the preflight asks for. */
  allowedHeaders?: string[];
  /** The request id header is always added. */
  exposedHeaders?: string[];
  /** Allow cookies cross-origin. Cannot be combined with origin '*'. */
  credentials?: boolean;
  /** Seconds a browser may cache a preflight. Default 600. */
  maxAge?: number;
  /** Limit CORS to these URL prefixes, e.g. ['/api']. Default: every URL. */
  paths?: string[];
}

export interface MeshPeerOptions {
  url: string;
  /** At least 16 characters; `white mesh keygen` makes one. */
  secret?: string;
  /** /ready fails while this peer is down. */
  required?: boolean;
  /** false: no events are sent to this peer. */
  events?: boolean;
  timeout?: Duration;
  retries?: number;
  retryDelay?: Duration;
  breaker?: false | { threshold?: number; cooldown?: Duration };
}

export interface MeshConfig {
  /** The name this service has for its peers. */
  name: string;
  peers?: Record<string, string | MeshPeerOptions>;
  secret?: string;
  /** Services that may call this one without being a peer. */
  accept?: string[];
  /** URL prefixes that accept only signed calls. Default: /internal and /api/internal. */
  protect?: string[];
  /** Allowed clock difference in ms or as a duration. */
  skew?: Duration;
  /** Shared replay protection for several instances: claim(key, ttlMs) resolves to true the first time. */
  nonces?: { claim(key: string, ttlMs: number): boolean | Promise<boolean> };
  maxResponse?: number;
  meta?: Record<string, unknown>;
  timeout?: Duration;
  retries?: number;
  retryDelay?: Duration;
  breaker?: false | { threshold?: number; cooldown?: Duration };
}

export type TrustProxy =
  | false
  | number
  | string
  | string[]
  | { hops: number }
  | { proxies: string[] }
  | ((address: string, hop: number) => boolean);

export type PluginEntry = string | Plugin<any> | [string | Plugin<any>, unknown?];

export interface WhiteConfig {
  /** Default: the PORT environment variable, otherwise 3000. */
  port?: number | null;
  /** Address to listen on; null: all interfaces. */
  host?: string | null;
  /** Used by it.w.date() and it.w.number(). Default 'en'. */
  locale?: string;
  dev?: { reload?: boolean };
  /** Milliseconds for the whole shutdown, running requests and onClose handlers included. */
  shutdownTimeout?: number;
  trustProxy?: TrustProxy;
  requestId?: {
    header?: string;
    accept?: 'trusted' | 'never' | 'always';
    pattern?: RegExp;
    generate?: (req: Request) => string;
  };
  protocols?: {
    enforce?: 'error' | 'critical' | 'off';
    allow?: Array<{ protocol: string; reason: string; until?: string }>;
    block?: string[];
    definitions?: unknown[];
  };
  dirs?: { routes?: string; views?: string; public?: string; meta?: string; migrations?: string };
  view?: { engine?: 'eta' };
  log?: { level?: string | null };
  env?: { required?: string[] };
  /** false disables the health endpoints. */
  health?: false | { path?: string; readyPath?: string; checks?: Record<string, () => unknown | Promise<unknown>> };
  /** Signs cookies and fills req.signedCookies. Default: the COOKIE_SECRET variable. A list rotates secrets (newest first). */
  cookies?: { secret?: string | string[] | null };
  /** Files in dirs.public. `versioned` applies to URLs with ?v=<hash> (it.w.asset). false: no static files. */
  static?: false | { maxAge?: Duration; versioned?: Duration };
  /** false disables; an object is passed to the compression middleware. */
  compression?: boolean | Record<string, unknown>;
  /** Timeouts of the Node HTTP server, in ms. null keeps Node's own value. */
  server?: { keepAliveTimeout?: number | null; headersTimeout?: number | null; requestTimeout?: number | null };
  security?: {
    /** false disables security headers; an object is passed to helmet. */
    helmet?: boolean | Record<string, unknown>;
    /** true: defaults plus a per-request nonce; false: off; an object: directives. */
    csp?: boolean | Record<string, string[] | null>;
    bodyLimit?: string | number;
    rateLimit?: false | { windowMs?: number; limit?: number; api?: { limit?: number } };
    /** CSRF origin check; false disables. */
    origin?: false | { allowed?: string[] };
    /** Cross-origin requests; off by default. */
    cors?: boolean | CorsOptions;
  };
  mesh?: false | MeshConfig;
  plugins?: PluginEntry[];
}

export interface ResolvedConfig extends WhiteConfig {
  port: number;
  dirs: Required<NonNullable<WhiteConfig['dirs']>>;
  /** Likely typos found in the config, for example 'Unknown config key "plugin": did you mean "plugins"?'. */
  readonly warnings: string[];
}

export function loadConfig(root?: string): Promise<ResolvedConfig>;
export function resolveConfig(user?: WhiteConfig): ResolvedConfig;

/** Returns its argument; gives editors completion and checking for white.config.js. */
export function defineConfig(config: WhiteConfig): WhiteConfig;

// ── App, context, routes, plugins ────────────────────────────────────────

export interface CacheOptions {
  ttl?: Duration;
  max?: number;
}

export interface Cache {
  get<T = unknown>(key: string): T | undefined;
  set<T>(key: string, value: T, ttl?: Duration): T;
  has(key: string): boolean;
  delete(key: string): boolean;
  clear(): void;
  /** Runs `fn` once even when many callers ask at the same time; a failure is not cached. */
  wrap<T>(key: string, fn: () => T | Promise<T>, ttl?: Duration): Promise<T>;
  readonly size: number;
}

export function createCache(options?: CacheOptions): Cache;
/** Route middleware that sets Cache-Control. 0 sends no-store. */
export function cacheControl(time: Duration, options?: { visibility?: 'public' | 'private' }): RequestHandler;
export function duration(value: Duration): number;

export interface RouteInfo {
  method: string;
  path: string;
  file: string;
  approximate?: boolean;
  pattern?: boolean;
}

export interface PeerResponse<T = unknown> {
  status: number;
  ok: boolean;
  headers: Headers;
  text: string;
  json: T | undefined;
  peer: string;
  attempts: number;
  ms: number;
}

export interface PeerRequestOptions {
  json?: unknown;
  form?: Record<string, string>;
  body?: string | Uint8Array;
  query?: Record<string, string | number | boolean>;
  headers?: Record<string, string>;
  timeout?: Duration;
  retries?: number;
  idempotent?: boolean;
  retryStatus?: number[];
  signal?: AbortSignal;
}

export interface Peer {
  readonly name: string;
  readonly url: string;
  request(method: string, path: string, options?: PeerRequestOptions): Promise<PeerResponse>;
  /** The parsed JSON body; throws UpstreamError when the answer is not 2xx. */
  json<T = unknown>(method: string, path: string, options?: PeerRequestOptions): Promise<T>;
  get(path: string, options?: PeerRequestOptions): Promise<PeerResponse>;
  head(path: string, options?: PeerRequestOptions): Promise<PeerResponse>;
  post(path: string, options?: PeerRequestOptions): Promise<PeerResponse>;
  put(path: string, options?: PeerRequestOptions): Promise<PeerResponse>;
  patch(path: string, options?: PeerRequestOptions): Promise<PeerResponse>;
  delete(path: string, options?: PeerRequestOptions): Promise<PeerResponse>;
}

export interface MeshEvent<T = any> {
  id: string;
  type: string;
  data: T;
  from: string;
  at: string;
}

export interface Mesh {
  readonly name: string;
  peer(name: string): Peer;
  addPeer(name: string, spec: string | MeshPeerOptions): Peer;
  removePeer(name: string): void;
  setPeerUrl(name: string, url: string): Peer;
  /** Signed-calls-only middleware; { allow } limits a route to some services. */
  auth(options?: { allow?: string[] }): RequestHandler;
  status(): Promise<Array<{ name: string; ok: boolean; ms?: number; version?: string; breaker?: string; error?: string }>>;
  on(pattern: string, handler: (event: MeshEvent) => void | Promise<void>): void;
  /** Sends an event to the peers (or { to }). With { wait: false } it returns at once with the peers it was queued for. */
  emit(type: string, data: unknown, options: { to?: string | string[]; wait: false; timeout?: Duration }): Promise<{ id: string; queued: string[] }>;
  emit(type: string, data?: unknown, options?: { to?: string | string[]; wait?: true; timeout?: Duration }): Promise<{ id: string; delivered: string[]; failed: Array<{ peer: string; error: string }> }>;
  isInternal(req: Request): boolean;
}

export interface Context {
  config: ResolvedConfig;
  root: string;
  dev: boolean;
  /** Resolves a path against the project root. */
  abs(path: string): string;
  log: Logger;
  /** Every route registered so far, with the file it came from. */
  routes: RouteInfo[];
  cache: Cache;
  /** Registers cleanup (close a database). Runs on shutdown and when start-up fails, last registered first. */
  onClose(fn: () => void | Promise<void>, options?: { name?: string }): void;
  readonly state: 'created' | 'starting' | 'running' | 'stopping' | 'stopped';
  protocols: any;
  /** Present when `mesh` is configured. */
  mesh?: Mesh;
}

/** A route file: export default (router, ctx) => { ... } */
export type RouteFunction = (router: Router, ctx: Context) => void | Promise<void>;

/** `export const GET = ...` in a route file: a handler, or an array of handlers. */
export type MethodHandler = RequestHandler | RequestHandler[];

/** A plugin: function (app, ctx, options). */
export type Plugin<Options = any> = (app: Express, ctx: Context, options?: Options) => void | Promise<void>;

/** The methods a route file may export, in upper case. */
export const HTTP_METHODS: readonly ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/** Returns its argument; gives editors completion for a route file or a _middleware.js. */
export function defineRoute(route: RouteFunction): RouteFunction;
/** Returns its argument; gives editors completion for a plugin. */
export function definePlugin<Options = any>(plugin: Plugin<Options>): Plugin<Options>;

export interface WhiteApp {
  app: Express;
  ctx: Context;
  /** Resolves with the HTTP server. Pass { signals: false } to leave SIGTERM and SIGINT alone. */
  start(options?: { signals?: boolean }): Promise<Server>;
  stop(options?: { reason?: string }): Promise<{ forced: boolean; errors: unknown[]; pending: string[]; abandoned: string[] }>;
  readonly state: Context['state'];
  readonly server: Server | null;
}

export function createApp(config: ResolvedConfig, root?: string): Promise<WhiteApp>;

// ── Errors ───────────────────────────────────────────────────────────────

/** Throw from a route: the error handler turns it into a response (JSON or HTML). */
export class HttpError extends Error {
  constructor(status?: number, message?: string, details?: unknown);
  status: number;
  details?: unknown;
}
export class BadRequestError extends HttpError {
  constructor(message?: string, details?: unknown);
}
export class UnauthorizedError extends HttpError {
  constructor(message?: string);
}
export class ForbiddenError extends HttpError {
  constructor(message?: string);
}
export class NotFoundError extends HttpError {
  constructor(message?: string);
}
export class ConflictError extends HttpError {
  constructor(message?: string);
}
export class ValidationError extends HttpError {
  constructor(details: unknown, message?: string);
}

/** Errors raised by the framework itself. `code` is stable; `hint` says what to do next. */
export class WhiteError extends Error {
  constructor(message: string, options?: { code?: string; hint?: string; details?: unknown; cause?: unknown });
  code: string;
  hint?: string;
  details?: unknown;
}
export class ConfigError extends WhiteError {}
export class LifecycleError extends WhiteError {}
export class PortInUseError extends WhiteError {
  port: number;
}
export class ListenError extends WhiteError {
  port: number;
}
export class RouteLoadError extends WhiteError {}
export class PluginResolutionError extends WhiteError {}
export class ProtocolError extends WhiteError {}
export class MigrationError extends WhiteError {}
/** A call to another service failed (no answer, timeout, open circuit). Answers 502, 503 or 504 when not caught. */
export class UpstreamError extends HttpError {
  constructor(peer: string, message: string, options?: { status?: number; cause?: unknown; upstreamStatus?: number; response?: PeerResponse });
  peer: string;
  upstreamStatus?: number;
  response?: PeerResponse;
}
export class SignatureError extends Error {
  constructor(reason: string);
  reason: string;
}

// ── Helpers ──────────────────────────────────────────────────────────────

export interface SchemaLike {
  safeParse(value: unknown): { success: true; data: any } | { success: false; error?: { issues?: Array<{ path?: Array<string | number>; message: string }> } };
}

/** Validates params, query and body with zod or any schema that has .safeParse(); results are in req.valid. */
export function validate(schemas: { params?: SchemaLike; query?: SchemaLike; body?: SchemaLike }): RequestHandler;

type EnvType = 'string' | 'number' | 'integer' | 'port' | 'boolean' | 'url';
type EnvSpec = EnvType | readonly string[] | { type?: EnvType; default?: unknown; optional?: boolean };

/** Reads and checks environment variables; every problem is reported at once, the result is frozen. */
export function defineEnv<T extends Record<string, EnvSpec>>(spec: T, source?: Record<string, string | undefined>): Readonly<Record<keyof T, any>>;

export interface TemplateHelpers {
  date(value: Date | string | number, options?: Intl.DateTimeFormatOptions): string;
  number(value: number | string, options?: Intl.NumberFormatOptions): string;
  truncate(text: string, length?: number, tail?: string): string;
  classes(...parts: Array<string | false | null | undefined | Record<string, unknown>>): string;
  active(current: string, href: string, options?: { exact?: boolean }): boolean;
  slug(text: string): string;
}
export function createHelpers(locale?: string): TemplateHelpers;

/** Does this client expect JSON rather than HTML? Also available as req.wantsJson. */
export function wantsJson(req: Request): boolean;

export function normalizeCors(cors: boolean | CorsOptions | undefined): (Required<Pick<CorsOptions, 'origin' | 'methods' | 'credentials' | 'maxAge'>> & CorsOptions) | null;

// ── Service-to-service (mesh) ────────────────────────────────────────────

export interface ClientOptions {
  /** The name of the service being called. */
  name: string;
  /** The name of the caller (what the other side knows this service as). */
  from: string;
  url: string;
  /** At least 16 characters. */
  secret: string;
  timeout?: Duration;
  retries?: number;
  retryDelay?: Duration;
  maxDelay?: Duration;
  maxResponse?: number;
  breaker?: false | { threshold?: number; cooldown?: Duration };
  log?: Logger;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}
/** A signed client for code that is not a route (a worker, a script). */
export function createClient(options: ClientOptions): Peer & { breaker: Breaker | null };

export interface Breaker {
  readonly state: 'closed' | 'open' | 'half-open';
  readonly failures: number;
  allow(): boolean;
  success(): void;
  failure(): void;
}
export function createBreaker(options?: { threshold?: number; cooldown?: Duration; now?: () => number }): Breaker;
export function createNonceStore(options?: { max?: number; now?: () => number }): {
  claim(key: string, ttlMs: number): boolean;
  release(key: string): void;
  readonly size: number;
};
/** Route middleware for signed service calls; needs `mesh` in the config. */
export function serviceAuth(options?: { allow?: string[] }): RequestHandler;
export function signRequest(options: Record<string, unknown>): Record<string, string>;
export function verifyRequest(options: Record<string, unknown>): unknown;
export function normalizeMesh(mesh: MeshConfig | false): unknown;

// ── Lower level ──────────────────────────────────────────────────────────

export class ResourceStack {
  constructor(options?: { log?: Logger });
  add(fn: () => void | Promise<void>, options?: { name?: string }): void;
}
export function normalizeTrustProxy(value: TrustProxy): { setting: unknown };
export function scanRoutes(base: string, root?: string): Promise<{
  routes: Array<{ file: string; rel: string; group: 'api' | 'client'; url: string }>;
  middleware: Array<{ file: string; rel: string; group: 'api' | 'client'; url: string }>;
  problems: Array<{ code: string; message: string; file?: string }>;
}>;
export function resolveModule(spec: string, root: string): unknown;
export class ProtocolRegistry {}
export function createCompatibilityEngine(...args: unknown[]): unknown;
export function loadProtocolState(config: ResolvedConfig, root: string): unknown;
export function defineMigration(definition: Record<string, unknown>): unknown;
