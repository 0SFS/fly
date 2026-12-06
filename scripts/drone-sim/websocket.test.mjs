import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { acceptKey, acceptWebSocket, createFrameParser, encodeFrame, OPCODE, WebSocketProtocolError } from "./websocket.mjs";

function maskFrame(opcode, payload, fin = true, mask = Buffer.from([0x11, 0x22, 0x33, 0x44])) {
  const body = Buffer.from(payload);
  const masked = Buffer.alloc(body.length);
  for (let i = 0; i < body.length; i++) masked[i] = body[i] ^ mask[i & 3];
  const header = Buffer.alloc(body.length < 126 ? 2 : body.length < 65536 ? 4 : 10);
  header[0] = (fin ? 0x80 : 0) | opcode;
  if (body.length < 126) header[1] = 0x80 | body.length;
  else if (body.length < 65536) { header[1] = 0x80 | 126; header.writeUInt16BE(body.length, 2); }
  else { header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(body.length), 2); }
  return Buffer.concat([header, mask, masked]);
}

describe("drone-sim RFC 6455 websocket", () => {
  it("computes the RFC 6455 Sec-WebSocket-Accept key", () => {
    expect(acceptKey("dGhlIHNhbXBsZSBub25jZQ==")).toBe("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  });

  it("parses incremental masked frames across arbitrary chunk boundaries", () => {
    const parser = createFrameParser({ maxBytes: 1024 * 1024 });
    const small = maskFrame(OPCODE.TEXT, "hello");
    const mediumPayload = Buffer.alloc(300, 0xab);
    const medium = maskFrame(OPCODE.BINARY, mediumPayload);
    const stream = Buffer.concat([small, medium]);

    const parsed = [];
    for (let i = 0; i < stream.length; i += 7) {
      parsed.push(...parser.push(stream.subarray(i, i + 7)));
    }
    expect(parsed).toHaveLength(2);
    expect(parsed[0].opcode).toBe(OPCODE.TEXT);
    expect(parsed[0].payload.toString("utf8")).toBe("hello");
    expect(parsed[1].opcode).toBe(OPCODE.BINARY);
    expect(parsed[1].payload.equals(mediumPayload)).toBe(true);
  });

  it("rejects unmasked client frames and oversized frames", () => {
    const parser = createFrameParser({ maxBytes: 16 });
    expect(() => parser.push(encodeFrame(OPCODE.TEXT, "nope"))).toThrow(WebSocketProtocolError);
    expect(() => parser.push(maskFrame(OPCODE.BINARY, Buffer.alloc(32)))).toThrow(/too large/i);
  });

  it("round-trips text, binary, and close over Node's global WebSocket", async () => {
    const server = createServer();
    const received = [];
    server.on("upgrade", (req, socket, head) => {
      const ws = acceptWebSocket(req, socket, head);
      if (!ws) return;
      ws.on("text", text => {
        received.push(text);
        ws.sendJson({ echo: JSON.parse(text) });
      });
      ws.on("binary", bytes => {
        ws.sendBinary(Buffer.concat([Buffer.from([0xfe]), bytes]));
      });
    });

    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    try {
      const client = new WebSocket(`ws://127.0.0.1:${port}/`);
      client.binaryType = "arraybuffer";
      await new Promise((resolve, reject) => {
        client.addEventListener("open", resolve, { once: true });
        client.addEventListener("error", reject, { once: true });
      });

      const textReply = new Promise(resolve => client.addEventListener("message", e => resolve(e.data), { once: true }));
      client.send(JSON.stringify({ ok: 1 }));
      expect(JSON.parse(await textReply)).toEqual({ echo: { ok: 1 } });

      const binReply = new Promise(resolve => client.addEventListener("message", e => resolve(new Uint8Array(e.data)), { once: true }));
      client.send(new Uint8Array([1, 2, 3, 4]));
      expect([...await binReply]).toEqual([0xfe, 1, 2, 3, 4]);

      const closed = new Promise(resolve => client.addEventListener("close", resolve, { once: true }));
      client.close(1000, "done");
      await closed;
      expect(received).toEqual(['{"ok":1}']);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
});
