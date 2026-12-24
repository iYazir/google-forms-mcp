#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildGoogleFormsMcpServer } from "./mcpServer.js";
import { InMemoryShortLinkStore, LinkShortener, shortenerProvider } from "./shortLinks.js";

async function main() {
  const accessToken = process.env.GOOGLE_ACCESS_TOKEN?.trim();
  if (!accessToken) {
    console.error(
      "Error: GOOGLE_ACCESS_TOKEN environment variable is required in stdio mode."
    );
    process.exit(1);
  }

  const server = buildGoogleFormsMcpServer(accessToken, {
    userId: "local",
    shortener: new LinkShortener({
      store: new InMemoryShortLinkStore(),
      provider: shortenerProvider(process.env),
    }),
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("google-forms-mcp running over stdio");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Startup failed.");
  process.exit(1);
});
