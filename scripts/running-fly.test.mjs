import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it } from "vitest";
import { runningFlyUrl } from "./running-fly.mjs";

const page = (dev, name) =>
  `<script type="application/json" id="foss-earth-built-from">${JSON.stringify({ dev, app: { name } })}</script>`;

it("only offers an existing Fly dev server and leaves other port conflicts to Vite", async () => {
  let html = page(true, "@0sfs/fly");
  const server = createServer((request, response) => {
    response.writeHead(request.url === "/fly/" ? 200 : 404, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  try {
    expect(await runningFlyUrl(port, false)).toBe(`http://localhost:${port}/fly/`);
    for (html of [page(false, "@0sfs/fly"), page(true, "foss-earth"), "<title>Other server</title>"]) {
      expect(await runningFlyUrl(port, false)).toBeNull();
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  expect(await runningFlyUrl(port, false)).toBeNull();
});
