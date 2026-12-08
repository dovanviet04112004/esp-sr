import createMiddleware from "next-intl/middleware";
import { NextRequest } from "next/server";

import { routing } from "./i18n/routing";
import { isProduction } from "./lib/env";

const localeRouting = createMiddleware(routing);

// React's dev tooling evaluates code; a production page never does.
const kEval = isProduction ? "" : " 'unsafe-eval'";

// The api and its socket answer on this origin behind Traefik (KEHOACH 10.2), so 'self' covers them.
function policyFor(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${kEval}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Send a bare path to its locale, and give each page a fresh script nonce; Next reads the nonce off the request's own
 *  policy and puts it on every script it writes (KEHOACH 10.14). */
export default function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const policy = policyFor(nonce);
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", policy);
  const response = localeRouting(new NextRequest(request, { headers }));
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  // Everything but the api, Next's own assets and anything with a file extension, so a bare "/" still opens.
  matcher: "/((?!api|ws|_next|.*\\..*).*)",
};
