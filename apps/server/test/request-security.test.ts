import { describe, expect, it } from "vitest";
import {
  allowedOriginForHost,
  buildAllowedOrigins,
  cookieShouldBeSecure,
  isLocalRequest,
  originAllowed,
  originMatchesRequestHost,
  secFetchSiteAllowed,
  requestHostHeader,
  stripHostPort,
} from "../src/server/request-security.js";

const PROXY_HEADERS = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "tailscale-user-login",
  "tailscale-user-name",
  "tailscale-user-profile-pic",
  "tailscale-headers-info",
] as const;

function headers(values: Record<string, string> = {}) {
  return (name: string) => values[name.toLowerCase()];
}

describe("request security helpers", () => {
  it("strips ports from Host values including IPv6 literals", () => {
    expect(stripHostPort("127.0.0.1:3000")).toBe("127.0.0.1");
    expect(stripHostPort("Board.Tailnet.Example:443")).toBe("board.tailnet.example");
    expect(stripHostPort("[::1]:3000")).toBe("::1");
  });

  it("treats a request as local only with loopback socket, loopback Host, and no proxy headers", () => {
    expect(isLocalRequest({
      socketAddress: "127.0.0.1",
      hostHeader: "127.0.0.1:3000",
      header: headers(),
    })).toBe(true);
    expect(isLocalRequest({
      socketAddress: "::1",
      hostHeader: "localhost",
      header: headers(),
    })).toBe(true);
  });

  it("does not treat a non-loopback socket as local even with a loopback Host", () => {
    expect(isLocalRequest({
      socketAddress: "172.30.0.2",
      hostHeader: "127.0.0.1",
      header: headers(),
    })).toBe(false);
    expect(isLocalRequest({
      socketAddress: "203.0.113.9",
      hostHeader: "localhost",
      header: headers(),
    })).toBe(false);
  });

  it("does not treat a loopback Host alone as local", () => {
    expect(isLocalRequest({
      socketAddress: "unknown",
      hostHeader: "127.0.0.1",
      header: headers(),
    })).toBe(false);
  });

  for (const name of PROXY_HEADERS) {
    it(`does not treat a proxied request with ${name} as local`, () => {
      expect(isLocalRequest({
        socketAddress: "127.0.0.1",
        hostHeader: "127.0.0.1",
        header: headers({ [name]: "1" }),
      })).toBe(false);
    });
  }

  it("rejects a missing or mismatched Origin against the request Host", () => {
    const allowed = buildAllowedOrigins({ publicUrl: "https://board.tailnet.example" });
    expect(originAllowed(undefined, "127.0.0.1:3000", allowed)).toBe(false);
    expect(originAllowed("", "127.0.0.1:3000", allowed)).toBe(false);
    expect(originAllowed("null", "127.0.0.1:3000", allowed)).toBe(false);
    expect(originAllowed("https://evil.example", "127.0.0.1:3000", allowed)).toBe(false);
    expect(originAllowed("http://127.0.0.1:3000", "127.0.0.1:3000", allowed)).toBe(true);
    expect(originAllowed("https://board.tailnet.example", "board.tailnet.example", allowed)).toBe(true);
  });

  it("compares Origin scheme, host, and port against the registered origin", () => {
    const allowed = buildAllowedOrigins({ publicUrl: "https://board.tailnet.example" });
    expect(originAllowed("https://board.tailnet.example", "board.tailnet.example", allowed)).toBe(true);
    expect(originAllowed("https://board.tailnet.example:443", "board.tailnet.example", allowed)).toBe(true);
    expect(originAllowed("https://board.tailnet.example:443", "board.tailnet.example:443", allowed)).toBe(true);
    expect(originAllowed("https://board.tailnet.example:9999", "board.tailnet.example", allowed)).toBe(false);
    expect(originAllowed("http://board.tailnet.example", "board.tailnet.example", allowed)).toBe(false);
    expect(originAllowed("http://board.tailnet.example:8445", "board.tailnet.example", allowed)).toBe(false);
    expect(originAllowed("http://127.0.0.1:3000", "127.0.0.1:3000", allowed)).toBe(true);
    expect(originAllowed("http://127.0.0.1:80", "127.0.0.1", allowed)).toBe(true);
    expect(originAllowed("http://127.0.0.1:9999", "127.0.0.1:3000", allowed)).toBe(false);
    expect(originAllowed("https://127.0.0.1:3000", "127.0.0.1:3000", allowed)).toBe(false);
  });

  it("builds the allowlist from loopback, docker, Public URL, and OPEN_MCP_ALLOWED_HOSTS", () => {
    const allowed = buildAllowedOrigins({
      publicUrl: "https://board.tailnet.example",
      allowedHostsEnv: "lan.example, https://phone.example",
    });
    expect(allowedOriginForHost("127.0.0.1:3000", allowed)?.host).toBe("127.0.0.1");
    expect(allowedOriginForHost("localhost", allowed)?.host).toBe("localhost");
    expect(allowedOriginForHost("host.docker.internal:3000", allowed)?.host).toBe("host.docker.internal");
    expect(allowedOriginForHost("board.tailnet.example", allowed)).toMatchObject({ https: true });
    expect(allowedOriginForHost("lan.example", allowed)).toMatchObject({ host: "lan.example", https: true });
    expect(allowedOriginForHost("phone.example", allowed)).toMatchObject({ https: true });
    expect(allowedOriginForHost("evil.example", allowed)).toBeNull();
  });

  it("sets Secure only when the allowed origin for that Host is HTTPS", () => {
    const allowed = buildAllowedOrigins({ publicUrl: "https://board.tailnet.example" });
    expect(cookieShouldBeSecure("127.0.0.1:3000", allowed)).toBe(false);
    expect(cookieShouldBeSecure("board.tailnet.example", allowed)).toBe(true);
  });

  it("treats a bare non-loopback allowed host as HTTPS unless it is explicitly http", () => {
    const bare = buildAllowedOrigins({ allowedHostsEnv: "board.tailnet.example" });
    expect(allowedOriginForHost("board.tailnet.example", bare)).toMatchObject({ https: true });
    expect(cookieShouldBeSecure("board.tailnet.example", bare)).toBe(true);
    const explicitHttp = buildAllowedOrigins({ allowedHostsEnv: "http://board.tailnet.example" });
    expect(allowedOriginForHost("board.tailnet.example", explicitHttp)).toMatchObject({ https: false });
    expect(cookieShouldBeSecure("board.tailnet.example", explicitHttp)).toBe(false);
  });

  it("allows same-origin, same-site, none, and a missing Sec-Fetch-Site header", () => {
    expect(secFetchSiteAllowed(undefined)).toBe(true);
    expect(secFetchSiteAllowed("")).toBe(true);
    expect(secFetchSiteAllowed("same-origin")).toBe(true);
    expect(secFetchSiteAllowed("same-site")).toBe(true);
    expect(secFetchSiteAllowed("none")).toBe(true);
    expect(secFetchSiteAllowed("cross-site")).toBe(false);
    expect(secFetchSiteAllowed(" Cross-Site ")).toBe(false);
  });

  it("during a pending upgrade, requires https Origin on a non-loopback Host", () => {
    expect(originMatchesRequestHost("http://board.tailnet.example", "board.tailnet.example", { pendingUpgrade: true })).toBe(false);
    expect(originMatchesRequestHost("https://board.tailnet.example", "board.tailnet.example", { pendingUpgrade: true })).toBe(true);
    expect(originMatchesRequestHost("http://127.0.0.1:3000", "127.0.0.1:3000", { pendingUpgrade: true })).toBe(true);
    expect(originMatchesRequestHost("http://localhost:3000", "localhost:3000", { pendingUpgrade: true })).toBe(true);
    expect(originMatchesRequestHost("http://[::1]:3000", "[::1]:3000", { pendingUpgrade: true })).toBe(true);
  });

  it("ignores X-Forwarded-Host while trust proxy is off", () => {
    expect(requestHostHeader(headers({
      host: "127.0.0.1:3000",
      "x-forwarded-host": "evil.example",
    }), false, "127.0.0.1")).toBe("127.0.0.1:3000");
    expect(requestHostHeader(headers({
      host: "127.0.0.1:3000",
      "x-forwarded-host": "board.tailnet.example",
    }), true, "127.0.0.1")).toBe("board.tailnet.example");
  });

  it("ignores X-Forwarded-Host from a non-loopback peer even when trust proxy is on", () => {
    expect(requestHostHeader(headers({
      host: "127.0.0.1:3000",
      "x-forwarded-host": "board.tailnet.example",
    }), true, "203.0.113.9")).toBe("127.0.0.1:3000");
    expect(requestHostHeader(headers({
      host: "board.tailnet.example",
      "x-forwarded-host": "evil.example",
    }), false, "127.0.0.1")).toBe("board.tailnet.example");
  });
});
