// Identity helpers: they do nothing at run time. They exist so that editors can offer
// completion and checking for a config, a route file or a plugin, in plain JavaScript too
// (through the type declarations in index.d.ts).
//
//   export default defineConfig({ port: 8080, security: { cors: { origin: ['https://app.example.com'] } } });
//   export default defineRoute((router, ctx) => { router.get('/', (req, res) => res.json({ ok: true })); });
//   export default definePlugin((app, ctx, options) => { app.use(...); });
export const defineConfig = (config) => config;
export const defineRoute = (route) => route;
export const definePlugin = (plugin) => plugin;
