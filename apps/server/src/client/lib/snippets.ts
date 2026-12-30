export type ClientTab = "rakazo" | "claude" | "cursor" | "http";

export function clientSnippet(tab: ClientTab, serverName: string, endpoint: string, key: string): string {
  const url = `${endpoint.replace(/\/$/, "")}/mcp`;
  const token = key || "omcp_YOUR_API_KEY";
  if (tab === "claude") {
    return JSON.stringify({
      mcpServers: {
        [serverName]: {
          command: "npx",
          args: ["-y", "mcp-remote", url, "--header", `Authorization: Bearer ${token}`],
        },
      },
    }, null, 2);
  }
  return JSON.stringify({
    mcpServers: {
      [serverName]: {
        url,
        headers: { Authorization: `Bearer ${token}` },
        // X-API-Key: ${token} is also accepted on /mcp and REST with the same scope rules.
      },
    },
  }, null, 2);
}

export function defaultEndpointChoice(): "same" | "container" | "other" {
  const host = window.location.hostname;
  if (host === "host.docker.internal") return "container";
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") return "same";
  if (window.location.protocol === "https:") return "other";
  return "same";
}

export function endpointForChoice(
  choice: "same" | "container" | "other" | "custom",
  custom: string,
  publicUrl: string,
): string {
  const port = window.location.port || "3000";
  if (choice === "same") return `http://127.0.0.1:${port}`;
  if (choice === "container") return `http://host.docker.internal:${port}`;
  if (choice === "other") return publicUrl.replace(/\/$/, "");
  return custom.replace(/\/$/, "");
}
