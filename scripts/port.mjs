import net from "node:net";

export const DEFAULT_SETUP_PORT = 3000;
export const DEFAULT_SETUP_HOST = "127.0.0.1";

export class PortInUseError extends Error {
  /**
   * @param {number} port
   * @param {string} host
   */
  constructor(port, host) {
    super(
      `Port ${port} is already in use on ${host}. Stop the process using that port, or choose a free port with --port <port> (or PORT=<port>).`,
    );
    this.name = "PortInUseError";
    this.code = "EADDRINUSE";
    this.port = port;
    this.host = host;
  }
}

/**
 * @param {unknown} value
 * @param {string} [label]
 * @returns {number}
 */
export function parsePortNumber(value, label = "port") {
  const raw = String(value ?? "").trim();
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid ${label} "${value}". Use an integer between 1 and 65535.`);
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid ${label} "${value}". Use an integer between 1 and 65535.`);
  }
  return port;
}

/**
 * @param {unknown} host
 * @returns {string}
 */
export function normalizeProbeHost(host) {
  const trimmed = String(host ?? "").trim() || DEFAULT_SETUP_HOST;
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1) || DEFAULT_SETUP_HOST;
  }
  return trimmed;
}

/**
 * @param {number} port
 * @param {string} [host]
 * @returns {Promise<boolean>}
 */
export function isPortAvailable(port, host = DEFAULT_SETUP_HOST) {
  const probeHost = normalizeProbeHost(host);
  return new Promise((resolve) => {
    const server = net.createServer();
    const finish = (available) => {
      server.removeAllListeners();
      resolve(available);
    };
    server.once("error", () => {
      finish(false);
    });
    server.listen({ port, host: probeHost, exclusive: true }, () => {
      server.close(() => finish(true));
    });
  });
}

/**
 * @param {{ startPort?: number, host?: string, maxAttempts?: number }} [options]
 * @returns {Promise<number>}
 */
export async function findFreePort({
  startPort = DEFAULT_SETUP_PORT,
  host = DEFAULT_SETUP_HOST,
  maxAttempts = 100,
} = {}) {
  const probeHost = normalizeProbeHost(host);
  const from = Math.max(1, Number(startPort) || DEFAULT_SETUP_PORT);
  const limit = Math.min(65535, from + Math.max(1, maxAttempts) - 1);

  for (let port = from; port <= limit; port++) {
    if (await isPortAvailable(port, probeHost)) {
      return port;
    }
  }

  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen({ port: 0, host: probeHost, exclusive: true }, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((err) => {
        if (err) reject(err);
        else if (!port) reject(new Error(`Unable to allocate a free port on ${probeHost}.`));
        else resolve(port);
      });
    });
  });
}

/**
 * @param {{
 *   requestedPort?: string | number | null,
 *   explicit?: boolean,
 *   host?: string,
 *   defaultPort?: number,
 * }} [options]
 * @returns {Promise<{
 *   port: number,
 *   host: string,
 *   requestedPort: number,
 *   fallback: boolean,
 * }>}
 */
export async function resolveSetupPort({
  requestedPort = null,
  explicit = false,
  host = DEFAULT_SETUP_HOST,
  defaultPort = DEFAULT_SETUP_PORT,
} = {}) {
  const probeHost = normalizeProbeHost(host);
  const port =
    requestedPort == null || String(requestedPort).trim() === ""
      ? parsePortNumber(defaultPort)
      : parsePortNumber(requestedPort);

  if (await isPortAvailable(port, probeHost)) {
    return { port, host: probeHost, requestedPort: port, fallback: false };
  }

  if (explicit) {
    throw new PortInUseError(port, probeHost);
  }

  const fallbackPort = await findFreePort({ startPort: port + 1, host: probeHost });
  return {
    port: fallbackPort,
    host: probeHost,
    requestedPort: port,
    fallback: true,
  };
}

/**
 * @param {string | undefined} baseUrl
 * @param {number} fromPort
 * @param {number} toPort
 * @returns {string | undefined}
 */
export function rewriteBaseUrlPort(baseUrl, fromPort, toPort) {
  if (!baseUrl) return baseUrl;
  try {
    const url = new URL(baseUrl);
    const currentPort = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    if (currentPort !== fromPort) return baseUrl.replace(/\/+$/, "");
    url.port = String(toPort);
    return url.toString().replace(/\/+$/, "");
  } catch {
    return baseUrl.replace(new RegExp(`:${fromPort}(?!\\d)`), `:${toPort}`).replace(/\/+$/, "");
  }
}
