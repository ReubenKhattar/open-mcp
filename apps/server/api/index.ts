import { createOpenMcpApp, type OpenMcpAppInstance } from "../src/server/app.js";

let instancePromise: Promise<OpenMcpAppInstance> | null = null;

function getInstance(): Promise<OpenMcpAppInstance> {
  if (!instancePromise) {
    instancePromise = createOpenMcpApp();
  }
  return instancePromise;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const instance = await getInstance();
    return instance.app.fetch(request);
  },
};
