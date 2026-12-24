import { createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  findFreePort,
  isPortAvailable,
  parsePortNumber,
  PortInUseError,
  resolveSetupPort,
  rewriteBaseUrlPort,
} from "./port.mjs";

/** @type {import("node:net").Server[]} */
const occupied = [];

/**
 * @param {number} port
 * @param {string} [host]
 */
async function occupyPort(port, host = "127.0.0.1") {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port, host, exclusive: true }, () => resolve(undefined));
  });
  occupied.push(server);
  return server;
}

async function occupyFreePort(host = "127.0.0.1") {
  const port = await findFreePort({ startPort: 41000, host, maxAttempts: 200 });
  await occupyPort(port, host);
  return port;
}

afterEach(async () => {
  while (occupied.length) {
    const server = occupied.pop();
    if (!server) continue;
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  }
});

describe("setup port helpers", () => {
  it("parses valid ports and rejects invalid values", () => {
    expect(parsePortNumber("3000")).toBe(3000);
    expect(() => parsePortNumber("0")).toThrow(/Invalid port/);
    expect(() => parsePortNumber("abc")).toThrow(/Invalid port/);
    expect(() => parsePortNumber("70000")).toThrow(/Invalid port/);
  });

  it("detects an occupied port on the bind host", async () => {
    const port = await occupyFreePort();
    expect(await isPortAvailable(port, "127.0.0.1")).toBe(false);
  });

  it("falls back to a free port when the default port is occupied", async () => {
    const defaultPort = await occupyFreePort();
    const resolved = await resolveSetupPort({
      requestedPort: defaultPort,
      explicit: false,
      host: "127.0.0.1",
      defaultPort,
    });

    expect(resolved.fallback).toBe(true);
    expect(resolved.requestedPort).toBe(defaultPort);
    expect(resolved.port).not.toBe(defaultPort);
    expect(await isPortAvailable(resolved.port, "127.0.0.1")).toBe(true);
  });

  it("fails fast when an explicit port is occupied", async () => {
    const port = await occupyFreePort();
    await expect(
      resolveSetupPort({
        requestedPort: port,
        explicit: true,
        host: "127.0.0.1",
      }),
    ).rejects.toSatisfy((err) => {
      expect(err).toBeInstanceOf(PortInUseError);
      expect(err).toMatchObject({ code: "EADDRINUSE", port, host: "127.0.0.1" });
      expect(String(err.message)).toMatch(new RegExp(`Port ${port} is already in use`));
      expect(String(err.message)).toMatch(/--port/);
      expect(String(err.stack || "")).not.toMatch(/EADDRINUSE: address already in use/);
      return true;
    });
  });

  it("rewrites a localhost base URL when the chosen port changes", () => {
    expect(rewriteBaseUrlPort("http://localhost:3000", 3000, 3001)).toBe("http://localhost:3001");
    expect(rewriteBaseUrlPort("http://127.0.0.1:3000/mcp", 3000, 3010)).toBe("http://127.0.0.1:3010/mcp");
  });
});
