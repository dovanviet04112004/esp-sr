import { holdSession, markSignedIn, reopenSession, sessionNow } from "./auth";
import { env } from "./env";

/** An answer that was not 2xx: the api's code, never prose (KEHOACH 4.10). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly fields: string[] = [],
  ) {
    super(code);
  }
}

// An answer about the password given; renewing and sending it again would count one guess twice.
const ANSWERED = new Set(["CREDENTIALS_REJECTED", "AUTH_LOCKED", "RATE_LIMITED"]);

const ACCOUNT_CHANGED = "ACCOUNT_CHANGED";
// Traefik's own limit answers in plain text, ahead of the api and its codes (KEHOACH 10.14).
const TOO_MANY_REQUESTS = 429;

interface Call extends Omit<RequestInit, "body"> {
  json?: unknown;
  /** A file sent as the whole body under its own type, as a recorded sample goes. */
  file?: Blob;
  /** "blob" reads the answer as a file, such as a sample zip, instead of JSON. */
  as?: "blob";
}

async function errorOf(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as { message?: string; fields?: string[] };
    return new ApiError(res.status, body.message ?? "UNKNOWN", body.fields ?? []);
  } catch {
    return new ApiError(res.status, res.status === TOO_MANY_REQUESTS ? "RATE_LIMITED" : "UNKNOWN");
  }
}

/** Call the api with the session's token; one 401 renews the session once and sends the call again. */
export async function api<T>(path: string, call: Call = {}): Promise<T> {
  const { json, file, headers, as, ...rest } = call;
  const send = (token: string | null) =>
    fetch(`${env.NEXT_PUBLIC_API_URL}${path}`, {
      ...rest,
      credentials: "include",
      headers: {
        ...(json === undefined ? {} : { "Content-Type": "application/json" }),
        ...(file === undefined ? {} : { "Content-Type": file.type }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : file,
    });
  const sender = sessionNow();
  let res = await send(sender.accessToken);
  if (res.status === 401) {
    const refused = await errorOf(res.clone());
    const token = ANSWERED.has(refused.code) ? null : await reopenSession();
    if (!token) {
      throw refused;
    }
    // The cookie may now hold another account, and a call made as one account is never sent as another.
    if (sender.user !== null && sessionNow().user?.id !== sender.user.id) {
      throw new ApiError(res.status, ACCOUNT_CHANGED);
    }
    res = await send(token);
  }
  if (!res.ok) {
    throw await errorOf(res);
  }
  if (as === "blob") {
    return (await res.blob()) as T;
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Send one large file as the whole body and report how much went, as fetch cannot (KEHOACH 10.9); one 401 renews the
 *  session and sends it again, as api does.
 *  @param onShare the share sent so far, 0 to 1
 */
export function sendFile<T>(path: string, file: File, contentType: string, onShare: (share: number) => void): Promise<T> {
  const attempt = (token: string | null, renewed: boolean): Promise<T> =>
    new Promise<T>((done, failed) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${env.NEXT_PUBLIC_API_URL}${path}`);
      xhr.withCredentials = true;
      xhr.setRequestHeader("Content-Type", contentType);
      if (token) {
        xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      }
      xhr.upload.onprogress = (event) => (event.lengthComputable ? onShare(event.loaded / event.total) : undefined);
      xhr.onerror = () => failed(new TypeError("NETWORK_UNREACHABLE"));
      xhr.onload = () => {
        const body = (() => {
          try {
            return JSON.parse(xhr.responseText) as { message?: string; fields?: string[] };
          } catch {
            return {};
          }
        })();
        if (xhr.status === 401 && !renewed) {
          void reopenSession().then((next) => (next ? attempt(next, true).then(done, failed) : failed(new ApiError(401, body.message ?? "UNKNOWN"))));
          return;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          done(body as T);
          return;
        }
        failed(new ApiError(xhr.status, body.message ?? "UNKNOWN", body.fields ?? []));
      };
      xhr.send(file);
    });
  return attempt(sessionNow().accessToken, false);
}

/** Sign in; the api sets the refresh cookie and the session starts here. */
export async function signIn(login: string, password: string): Promise<void> {
  const view = await api<{ accessToken: string; user: Parameters<typeof holdSession>[0]["user"] }>("/auth/login", {
    method: "POST",
    json: { login, password },
  });
  markSignedIn();
  holdSession(view);
}
