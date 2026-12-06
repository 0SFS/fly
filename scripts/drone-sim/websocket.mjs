/**
 * The server side of RFC 6455 WebSockets, for the development-only drone
 * simulator bridge. Only what the bridge needs: the opening handshake, masked
 * client frames, fragmentation, ping/pong and the closing handshake. Without a
 * dependency, fly's own install stays unchanged.
 */
import { createHash } from "node:crypto";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/** Large enough for an uncompressed-looking native still from either drone. */
export const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;

export const OPCODE = Object.freeze({ CONTINUATION: 0x0, TEXT: 0x1, BINARY: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xa });

export class WebSocketProtocolError extends Error {
  /** @param {number} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = "WebSocketProtocolError";
    this.code = code;
  }
}

/** The Sec-WebSocket-Accept value for a client's Sec-WebSocket-Key. */
export function acceptKey(key) {
  return createHash("sha1").update(`${key}${GUID}`).digest("base64");
}

/** One unmasked frame, as a server sends it. */
export function encodeFrame(opcode, payload = Buffer.alloc(0), fin = true) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const length = body.length;
  const header = Buffer.alloc(length < 126 ? 2 : length < 65536 ? 4 : 10);
  header[0] = (fin ? 0x80 : 0) | opcode;
  if (length < 126) header[1] = length;
  else if (length < 65536) { header[1] = 126; header.writeUInt16BE(length, 2); }
  else { header[1] = 127; header.writeBigUInt64BE(BigInt(length), 2); }
  return Buffer.concat([header, body]);
}

/**
 * Incremental frame parser. Chunks are joined once a whole frame has arrived,
 * so a multi-megabyte still is not copied once per network chunk.
 */
export function createFrameParser({ maxBytes = MAX_MESSAGE_BYTES, requireMask = true } = {}) {
  let chunks = [];
  let available = 0;
  let needed = 2;
  return {
    /** @returns {{ fin: boolean, opcode: number, payload: Buffer }[]} */
    push(chunk) {
      chunks.push(chunk);
      available += chunk.length;
      if (available < needed) return [];
      let buffer = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, available);
      chunks = [];
      available = 0;
      needed = 2;
      const frames = [];
      for (;;) {
        if (buffer.length < 2) { needed = 2; break; }
        const fin = (buffer[0] & 0x80) !== 0;
        const opcode = buffer[0] & 0x0f;
        const masked = (buffer[1] & 0x80) !== 0;
        if (buffer[0] & 0x70) throw new WebSocketProtocolError(1002, "Reserved WebSocket bits are set.");
        if (requireMask && !masked) throw new WebSocketProtocolError(1002, "Client frames must be masked.");
        let length = buffer[1] & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffer.length < 4) { needed = 4; break; }
          length = buffer.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          if (buffer.length < 10) { needed = 10; break; }
          const big = buffer.readBigUInt64BE(2);
          if (big > BigInt(maxBytes)) throw new WebSocketProtocolError(1009, "The WebSocket frame is too large.");
          length = Number(big);
          offset = 10;
        }
        if (length > maxBytes) throw new WebSocketProtocolError(1009, "The WebSocket frame is too large.");
        if (opcode >= 0x8 && (!fin || length > 125)) throw new WebSocketProtocolError(1002, "Invalid control frame.");
        const maskAt = offset;
        if (masked) offset += 4;
        if (buffer.length < offset + length) { needed = offset + length; break; }
        const payload = Buffer.from(buffer.subarray(offset, offset + length));
        if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= buffer[maskAt + (i & 3)];
        frames.push({ fin, opcode, payload });
        buffer = buffer.subarray(offset + length);
      }
      if (buffer.length) { chunks = [buffer]; available = buffer.length; }
      return frames;
    },
  };
}

/**
 * Completes the opening handshake for an HTTP upgrade request. Returns null
 * after answering a request that is not a WebSocket version 13 upgrade.
 *
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:stream").Duplex} socket
 * @param {Buffer} head
 * @param {{ maxBytes?: number, onPing?: (payload: Buffer) => Buffer | null }} [options]
 */
export function acceptWebSocket(req, socket, head, options = {}) {
  const key = req.headers["sec-websocket-key"];
  const upgrade = String(req.headers.upgrade ?? "").toLowerCase();
  if (req.method !== "GET" || upgrade !== "websocket" || req.headers["sec-websocket-version"] !== "13"
    || typeof key !== "string" || Buffer.from(key, "base64").length !== 16) {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    return null;
  }
  socket.write([
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
    "", "",
  ].join("\r\n"));
  return createConnection(socket, head, options);
}

/**
 * @param {import("node:stream").Duplex} socket
 * @param {Buffer | undefined} head
 * @param {{ maxBytes?: number, onPing?: (payload: Buffer) => Buffer | null }} options
 */
function createConnection(socket, head, options) {
  const maxBytes = options.maxBytes ?? MAX_MESSAGE_BYTES;
  const parser = createFrameParser({ maxBytes });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const listeners = { text: [], binary: [], close: [] };
  let open = true;
  let closeSent = false;
  let message = null;
  let messageBytes = 0;
  if ("setNoDelay" in socket && typeof socket.setNoDelay === "function") socket.setNoDelay(true);

  const emit = (type, ...args) => {
    for (const listener of listeners[type]) {
      try { listener(...args); } catch (error) { console.error(`[drone-sim] ${type} handler failed:`, error); }
    }
  };
  const write = frame => { if (!socket.destroyed) socket.write(frame); };
  const finish = (code, reason) => {
    if (!open) return;
    open = false;
    emit("close", code, reason);
  };
  const sendClose = (code, reason = "") => {
    if (closeSent) return;
    closeSent = true;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    write(encodeFrame(OPCODE.CLOSE, body));
  };
  const fail = (code, reason) => {
    sendClose(code, reason);
    finish(code, reason);
    socket.end();
  };
  const deliver = (opcode, payload) => {
    if (opcode === OPCODE.BINARY) { emit("binary", payload); return; }
    let text;
    try { text = decoder.decode(payload); } catch { fail(1007, "Text frames must be UTF-8."); return; }
    emit("text", text);
  };
  const onFrame = ({ fin, opcode, payload }) => {
    if (opcode === OPCODE.PING) {
      const reply = options.onPing ? options.onPing(payload) : payload;
      if (reply) write(encodeFrame(OPCODE.PONG, reply));
      return;
    }
    if (opcode === OPCODE.PONG) return;
    if (opcode === OPCODE.CLOSE) {
      const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      const reason = payload.length > 2 ? payload.subarray(2).toString("utf8") : "";
      sendClose(code === 1005 ? 1000 : code);
      finish(code, reason);
      socket.end();
      return;
    }
    if (opcode === OPCODE.CONTINUATION) {
      if (!message) { fail(1002, "Unexpected continuation frame."); return; }
      messageBytes += payload.length;
      if (messageBytes > maxBytes) { fail(1009, "The WebSocket message is too large."); return; }
      message.parts.push(payload);
      if (fin) {
        const complete = message;
        message = null;
        deliver(complete.opcode, Buffer.concat(complete.parts, messageBytes));
      }
      return;
    }
    if (opcode !== OPCODE.TEXT && opcode !== OPCODE.BINARY) { fail(1002, "Unknown WebSocket opcode."); return; }
    if (message) { fail(1002, "A new message started inside a fragmented one."); return; }
    if (fin) { deliver(opcode, payload); return; }
    message = { opcode, parts: [payload] };
    messageBytes = payload.length;
  };
  const onData = chunk => {
    if (!open) return;
    let frames;
    try { frames = parser.push(chunk); } catch (error) {
      fail(error instanceof WebSocketProtocolError ? error.code : 1002, error instanceof Error ? error.message : String(error));
      return;
    }
    for (const frame of frames) { if (!open) break; onFrame(frame); }
  };
  socket.on("data", onData);
  socket.on("error", () => finish(1006, "Socket error."));
  socket.on("close", () => finish(1006, "Socket closed."));
  if (head?.length) queueMicrotask(() => onData(head));

  return {
    get open() { return open; },
    /** @param {"text" | "binary" | "close"} type @param {(...args: any[]) => void} listener */
    on(type, listener) { listeners[type].push(listener); },
    sendText(text) { if (open) write(encodeFrame(OPCODE.TEXT, Buffer.from(text, "utf8"))); },
    sendJson(value) { if (open) write(encodeFrame(OPCODE.TEXT, Buffer.from(JSON.stringify(value), "utf8"))); },
    sendBinary(bytes) { if (open) write(encodeFrame(OPCODE.BINARY, Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes))); },
    close(code = 1000, reason = "") {
      if (!open) return;
      sendClose(code, reason);
      finish(code, reason);
      // Wait briefly for the peer's close frame, then drop the socket.
      setTimeout(() => socket.destroy(), 1000).unref?.();
      socket.end();
    },
  };
}
