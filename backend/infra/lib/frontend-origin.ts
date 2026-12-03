/** CDK context key that holds the one exact frontend origin allowed by CORS (AWS-4). */
export const FRONTEND_ORIGIN_CONTEXT = 'afterimage:frontendOrigin';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/**
 * Accepts only an exact browser origin: scheme, host and optional port, with no path, wildcard or
 * trailing slash. HTTPS is required except for a local dev server.
 */
export function parseFrontendOrigin(value: unknown): string {
  const fail = (why: string): never => {
    throw new Error(`Invalid frontend origin ${JSON.stringify(value)}: ${why}. Set -c ${FRONTEND_ORIGIN_CONTEXT}=https://host`);
  };
  if (typeof value !== 'string' || value === '') return fail('missing');
  if (value.includes('*')) return fail('wildcards are not allowed');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail('not a URL');
  }
  if (url.origin !== value) return fail('must be exactly scheme://host[:port] with no path or trailing slash');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
    return fail('must use https unless it is localhost');
  }
  return value;
}
