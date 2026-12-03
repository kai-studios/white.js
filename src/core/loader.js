import path from 'node:path';
import express from 'express';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { scanRoutes, trackMounts, collectRoutes } from './routes.js';
import { resolveModule, pickPluginFunction } from './resolve.js';
import { RouteLoadError, PluginResolutionError } from './white-error.js';

const imp = (file) => import(pathToFileURL(file).href);

// HTTP methods a route file may export directly:  export const GET = (req, res) => { ... }
export const HTTP_METHODS = Object.freeze(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

const isApiUrl = (urlPath) => urlPath === '/api' || urlPath.startsWith('/api/');

// Every method + path a router really contains goes to ctx.routes (banner, `white routes`, doctor)
function record(ctx, url, rel, router, mounts) {
  for (const r of collectRoutes(router, mounts)) {
    ctx.routes.push({
      method: r.method,
      path: (url === '/' ? '' : url) + (r.path === '/' ? '' : r.path) || '/',
      file: rel,
      ...(r.approximate && { approximate: true }),
      ...(r.pattern && { pattern: true }),
    });
  }
}

// Registers `export const GET`, `POST`, ... of a route file on its router. Each export is a
// handler or an array of handlers (middleware first, then the handler).
function mountMethodExports(router, mod, rel, log) {
  let count = 0;
  for (const method of HTTP_METHODS) {
    if (mod[method] === undefined) continue;
    const handlers = [mod[method]].flat();
    if (!handlers.length || !handlers.every((fn) => typeof fn === 'function')) {
      throw new RouteLoadError(`${rel}: "export ${method}" must be a function or an array of functions`, { code: 'ROUTE_INVALID_EXPORT' });
    }
    router[method.toLowerCase()]('/', ...handlers);
    count++;
  }
  // `export const get` is a typo that would otherwise be silently ignored
  for (const method of HTTP_METHODS) {
    if (typeof mod[method.toLowerCase()] === 'function' && mod[method] === undefined) {
      log.warn(`[routes] ${rel}: "export ${method.toLowerCase()}" is ignored, method exports are upper case: "export const ${method}"`);
    }
  }
  return count;
}

export async function loadRoutes(app, ctx) {
  const base = ctx.abs(ctx.config.dirs.routes);
  const { routes, middleware, problems } = await scanRoutes(base, ctx.root);
  if (problems.length) {
    throw new RouteLoadError(`Invalid route files:\n  - ${problems.map((p) => p.message).join('\n  - ')}`, {
      code: problems[0].code,
      details: problems,
      hint: 'Run "white doctor" for the full list of route problems.',
    });
  }

  // _middleware.js: runs before the routes at or below its folder, shallow before deep. It is
  // mounted before every route, so a guard cannot be skipped by a route that is matched earlier.
  // A broken guard stops the start-up: skipping it silently would leave the routes open.
  for (const mw of middleware) {
    const mod = await imp(mw.file);
    if (typeof mod.default !== 'function') {
      throw new RouteLoadError(`${mw.rel}: _middleware.js must export default function(router, ctx)`, { code: 'ROUTE_INVALID_MIDDLEWARE' });
    }
    const router = express.Router({ mergeParams: true });
    const mounts = trackMounts(router);
    await mod.default(router, ctx);
    // client/ has no URL prefix, so its middleware would also see /api: that one has its own folder
    const scoped = mw.group === 'client' && mw.url === '/' ? (req, res, next) => (isApiUrl(req.path) ? next() : router(req, res, next)) : router;
    app.use(mw.url, scoped);
    record(ctx, mw.url, mw.rel, router, mounts);
  }

  for (const route of routes) {
    const mod = await imp(route.file);
    const hasMethods = HTTP_METHODS.some((m) => mod[m] !== undefined);
    if (typeof mod.default !== 'function' && !hasMethods) {
      ctx.log.warn(`[routes] ${route.rel}: no default export function(router, ctx) and no method exports (GET, POST, ...), skipped`);
      continue;
    }
    const router = express.Router({ mergeParams: true });
    const mounts = trackMounts(router);
    if (typeof mod.default === 'function') await mod.default(router, ctx);
    mountMethodExports(router, mod, route.rel, ctx.log);
    app.use(route.url, router);
    record(ctx, route.url, route.rel, router, mounts);
  }
}

// Resolves a plugin the same way for `white plugin add`, startup and `white doctor`:
// returns the resolution without running any plugin code
export const resolvePlugin = (spec, root) => resolveModule(spec, root);

// Imports an already resolved plugin. A plugin is a module whose default export is
// function(app, ctx, options). Returns { plugin, module }.
async function loadResolved(resolution, spec, root) {
  let mod;
  try {
    mod = resolution.mode === 'require' ? createRequire(resolution.file)(resolution.file) : await imp(resolution.file);
  } catch (err) {
    throw new PluginResolutionError(`Plugin "${spec}" (${path.relative(root, resolution.file) || resolution.file}) failed to load: ${err.message}`, {
      code: 'PLUGIN_LOAD_FAILED',
      cause: err,
    });
  }
  const plugin = pickPluginFunction({ default: mod }) ?? pickPluginFunction(mod);
  if (!plugin) throw new PluginResolutionError(`"${spec}" must export a default function(app, ctx, options)`, { code: 'PLUGIN_INVALID' });
  return { plugin, module: mod };
}

// Loads a plugin by npm package name or by relative/absolute path; returns the function
export async function loadPluginModule(spec, root) {
  return (await loadResolved(resolvePlugin(spec, root), spec, root)).plugin;
}

// config.plugins items: 'name' | './path.js' | fn | ['name', options]
export async function loadPlugins(app, ctx) {
  for (const item of ctx.config.plugins ?? []) {
    const [target, options] = Array.isArray(item) ? item : [item];
    if (typeof target === 'function') {
      await target(app, ctx, options);
      continue;
    }
    const resolution = resolvePlugin(target, ctx.root);
    // An npm package is checked against the protocol registry BEFORE its code is imported
    if (resolution.kind === 'package') ctx.protocols?.assertPlugin(resolution.packageJson, target);
    const { plugin, module } = await loadResolved(resolution, target, ctx.root);
    // A local file may declare `export const white = { protocols: ... }`; it can only be read after import
    if (resolution.kind === 'path' && module.white) ctx.protocols?.assertPlugin({ name: target, white: module.white }, target);
    await plugin(app, ctx, options);
  }
}
