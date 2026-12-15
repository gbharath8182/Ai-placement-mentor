(function registerPlacementPwa() {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (document.head && !document.querySelector('link[rel="manifest"]')) {
        const link = document.createElement("link");
        link.rel = "manifest";
        link.href = "/manifest.webmanifest";
        document.head.appendChild(link);
    }
    if (!("serviceWorker" in navigator)) return;
    const isLocalHost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
    if (!window.isSecureContext && !isLocalHost) return;
    window.addEventListener("load", () => {
        navigator.serviceWorker.register("/sw.js").catch(() => null);
    });
})();
