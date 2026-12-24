import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const root = new URL("../../", import.meta.url);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const ENDPOINT = "https://forms-mcp.iyazir.workers.dev/mcp";

describe("listing files", () => {
  const { version, name } = read("package.json");
  const plugin = read(".antigravity-plugin/plugin.json");
  const gemini = read("gemini-extension.json");

  it("all carry the package version", () => {
    const server = read("server.json");
    assert.equal(server.version, version);
    assert.equal(server.packages[0].version, version);
    assert.equal(server.packages[0].identifier, name);
    assert.equal(plugin.version, version);
    assert.equal(gemini.version, version);
  });

  it("point to the hosted server", () => {
    assert.equal(read("mcp_config.json").mcpServers["google-forms"].url, ENDPOINT);
    assert.equal(gemini.mcpServers["google-forms"].url, ENDPOINT);
  });

  it("meet the Antigravity Marketplace rules", () => {
    assert.match(plugin.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.doesNotMatch(plugin.displayName, /^(Antigravity|Gemini|Claude|Cursor)/);
    assert.ok(plugin.description.length >= 120 && plugin.description.length <= 160);
    assert.ok(plugin.suggestedPrompts.length <= 3);
    assert.ok(existsSync(new URL(plugin.logo, root)));
  });
});
