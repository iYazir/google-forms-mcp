import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { it } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const entry = fileURLToPath(new URL("../stdio.js", import.meta.url));

it("serves tools over stdio with nothing else on stdout", async (t) => {
  const client = new Client({ name: "test", version: "1" });
  // Also after a failure: an open server process would keep the test run waiting.
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      env: { GOOGLE_ACCESS_TOKEN: "test" },
      stderr: "ignore",
    })
  );
  assert.equal((await client.listTools()).tools.length, 18);
  assert.match(client.getServerVersion()!.icons![0]!.src, /^data:image\/svg\+xml;base64,/);
});

it("exits with an error when the token is missing", () => {
  const result = spawnSync(process.execPath, [entry], { env: {}, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /GOOGLE_ACCESS_TOKEN/);
});
