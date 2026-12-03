// Does the client want JSON or HTML? Used for error responses (and available as req.wantsJson).
//
// 1. An explicit Accept header decides: a browser asks for text/html, an API client for
//    application/json.
// 2. With no preference (no Accept header, or "*/*" as curl and fetch() send by default) the
//    kind of request decides: anything under /api, an XMLHttpRequest, or a request that carries
//    a JSON body is an API call. Before this, curl http://host/api/missing answered with an HTML page.
export const isApiPath = (urlPath) => urlPath === '/api' || urlPath.startsWith('/api/');

export function wantsJson(req) {
  const accept = (req.get('accept') ?? '').trim();
  if (accept && accept !== '*/*') return req.accepts(['html', 'json']) === 'json';
  const urlPath = (req.originalUrl ?? req.url ?? '').split('?')[0];
  return isApiPath(urlPath) || req.xhr === true || Boolean(req.is('json'));
}
