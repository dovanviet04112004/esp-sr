// The lock screen's words come from both catalogues through a generated file, never typed here (KEHOACH 10.11).
importScripts("/sw-words.js");

// What the rows of a gathered push are, as its body names them; a body that names none reads as work.
const GATHERED_WORDS = { work: "gathered", news: "gatheredNews", mixed: "gatheredMixed" };

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function wording(body, words) {
  if (body.count > 1) {
    return (words[GATHERED_WORDS[body.gathered]] || words.gathered).replace("{count}", String(body.count));
  }
  return words[body.kind] || words.other;
}

self.addEventListener("push", (event) => {
  let body = {};
  try {
    body = event.data ? event.data.json() : {};
  } catch {
    body = {};
  }
  const locale = body.locale === "en" ? "en" : "vi";
  event.waitUntil(
    self.registration.showNotification(self.SW_NAME[locale], {
      body: wording(body, self.SW_WORDS[locale]),
      icon: "/icon-192.png",
      tag: body.tag || body.kind || "notice",
      renotify: body.renotify === true,
      data: { id: body.id || null, count: body.count || 1, locale },
    }),
  );
});

// A window already open is brought forward and moved, so a tap never stacks a second copy of the app.
async function reopen(target) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const held = windows.find((one) => one.url === target) || windows[0];
  if (!held) {
    return self.clients.openWindow(target);
  }
  const shown = await held.focus();
  // navigate() refuses a window this worker does not control; that one is in front all the same.
  return shown.url === target ? shown : shown.navigate(target).catch(() => shown);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const held = event.notification.data || {};
  // A gathered push stands for several rows, so it opens them all rather than the newest one.
  const path = held.count > 1 ? "/notifications?tab=unread" : held.id ? `/notifications/open/${held.id}` : "/notifications";
  event.waitUntil(reopen(new URL(`/${held.locale || "vi"}${path}`, self.location.origin).href));
});
