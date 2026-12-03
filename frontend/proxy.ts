import createMiddleware from "next-intl/middleware";

import { routing } from "./i18n/routing";

export default createMiddleware(routing);

export const config = {
  // Everything but the api, Next's own assets and anything with a file extension, so a bare "/" still opens.
  matcher: "/((?!api|ws|_next|.*\\..*).*)",
};
