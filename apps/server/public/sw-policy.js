(function (root) {
  function pathnameOf(url) {
    try {
      return new URL(url, "http://local.invalid").pathname;
    } catch {
      return String(url || "");
    }
  }

  function shouldBypassCache(url, request) {
    const path = pathnameOf(url);
    if (path === "/mcp" || path.startsWith("/mcp/")) return true;
    if (path.startsWith("/api/")) return true;
    if (path.startsWith("/oauth")) return true;
    if (path.startsWith("/.well-known/")) return true;
    if (request && String(request.method || "GET").toUpperCase() !== "GET") return true;
    if (request && request.headers && typeof request.headers.get === "function") {
      if (request.headers.get("authorization")) return true;
    }
    return false;
  }

  function isShellAsset(url) {
    const path = pathnameOf(url);
    return (
      path === "/" ||
      path === "/index.html" ||
      path === "/offline.html" ||
      path === "/manifest.webmanifest" ||
      path === "/sw.js" ||
      path === "/sw-policy.js" ||
      path.startsWith("/assets/") ||
      path.startsWith("/icons/") ||
      path === "/apple-touch-icon.png"
    );
  }

  root.OpenMcpSwPolicy = { shouldBypassCache, isShellAsset, pathnameOf };
})(typeof self !== "undefined" ? self : globalThis);
