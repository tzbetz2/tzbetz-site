// Sends www.tzbetz.net to tzbetz.net, so logins (which only return to tzbetz.net) and the login cookie work everywhere.
export async function onRequest({ request, next }) {
  const url = new URL(request.url);
  if (url.hostname === 'www.tzbetz.net') {
    url.hostname = 'tzbetz.net';
    return Response.redirect(url.toString(), 301);
  }
  return next();
}
