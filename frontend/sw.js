const CACHE_NAME = "placement-mentor-lessons-v1";
const CORE_SHELL_URLS = [
    "/",
    "/learn",
    "/privacy",
    "/terms",
    "/manifest.webmanifest",
    "/static/css/style.css",
    "/static/css/app.css",
    "/static/css/landing.css",
    "/static/js/theme.js",
    "/static/js/auth.js",
    "/static/js/app-shell.js",
    "/static/js/pwa.js",
    "/static/icons/icon-192.png"
];

const PRIVATE_PREFIXES = [
    "/auth/",
    "/ai/",
    "/resume/",
    "/mock-interview/",
    "/progress/",
    "/learning/",
    "/workspace/",
    "/activity/",
    "/analytics/",
    "/aptitude/",
    "/fundamentals/",
    "/prep-plan",
    "/feedback"
];

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then(async (cache) => {
            await Promise.all(
                CORE_SHELL_URLS.map((url) =>
                    cache.add(url).catch(() => null)
                )
            );
        }).then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener("message", (event) => {
    if (event.data && event.data.type === "CLEAR_LESSON_CACHE") {
        event.waitUntil(caches.delete(CACHE_NAME));
    }
});

function isCacheablePublicPath(pathname) {
    if (pathname === "/" || pathname === "/learn" || pathname === "/privacy" || pathname === "/terms" || pathname === "/manifest.webmanifest") {
        return true;
    }
    if (pathname.startsWith("/static/")) return true;
    if (pathname.startsWith("/topic/")) return true;
    if (pathname === "/curriculum" || pathname === "/domains" || pathname.startsWith("/topics/") || pathname === "/dsa/problems") {
        return true;
    }
    return false;
}

self.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.method !== "GET") return;
    if (request.headers.get("authorization")) return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    if (PRIVATE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) return;
    if (!isCacheablePublicPath(url.pathname)) return;

    if (url.pathname.startsWith("/static/") || url.pathname === "/manifest.webmanifest") {
        event.respondWith(
            caches.match(request).then((cached) => {
                const fetchPromise = fetch(request).then((networkRes) => {
                    const cacheHeader = (networkRes.headers.get("cache-control") || "").toLowerCase();
                    if (networkRes.ok && !cacheHeader.includes("no-store")) {
                        const copy = networkRes.clone();
                        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
                    }
                    return networkRes;
                }).catch(() => cached);
                return cached || fetchPromise;
            })
        );
        return;
    }

    event.respondWith(
        fetch(request)
            .then((networkRes) => {
                const cacheHeader = (networkRes.headers.get("cache-control") || "").toLowerCase();
                if (networkRes.ok && !cacheHeader.includes("no-store")) {
                    const copy = networkRes.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
                }
                return networkRes;
            })
            .catch(async () => {
                const cached = await caches.match(request);
                if (cached) return cached;
                if (url.pathname.startsWith("/topic/")) {
                    const fallbackPage = await caches.match("/learn");
                    if (fallbackPage) return fallbackPage;
                }
                return new Response("Offline: this lesson has not been cached on this device yet.", {
                    status: 503,
                    headers: { "Content-Type": "text/plain; charset=utf-8" }
                });
            })
    );
});
