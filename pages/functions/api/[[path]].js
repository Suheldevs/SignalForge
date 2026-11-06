// Forward every /api/* request to the signalforge Worker over the service
// binding. The original Request (and its pages.dev URL) is passed through, so
// cookies, the CSRF header and Google's OAuth redirect_uri all use this origin.
export async function onRequest({ request, env }) {
  return env.API.fetch(request);
}
