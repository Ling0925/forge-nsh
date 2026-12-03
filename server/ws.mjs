import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_FRAME_PAYLOAD = 1024 * 1024 * 2;

function encodeFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

/**
 * Minimal zero-dependency RFC 6455 WebSocket connection over a raw Node TCP socket.
 * Handles masked client frames, fragmentation, ping/pong heartbeats, and clean close.
 */
export function acceptWebSocket(request, socket, head) {
  const key = request.headers["sec-websocket-key"];
  if (!key || typeof key !== "string") {
    socket.destroy();
    return undefined;
  }
  const accept = createHash("sha1").update(key.trim() + WS_GUID).digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n"),
  );

  const emitter = new EventEmitter();
  let closed = false;
  let buffer = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  let fragmentedOpcode = null;
  let fragments = [];

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(pingTimer);
    emitter.emit("close");
  };

  const sendRaw = (opcode, payload) => {
    if (closed || socket.destroyed || !socket.writable) return false;
    try {
      socket.write(encodeFrame(opcode, payload));
      return true;
    } catch {
      cleanup();
      return false;
    }
  };

  const sendText = (text) => sendRaw(0x1, Buffer.from(String(text), "utf8"));
  const sendJson = (value) => sendText(JSON.stringify(value));
  const close = (code = 1000, reason = "") => {
    if (closed) return;
    const reasonBuf = Buffer.from(reason, "utf8").subarray(0, 120);
    const payload = Buffer.alloc(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    sendRaw(0x8, payload);
    socket.end();
    cleanup();
  };

  const pingTimer = setInterval(() => {
    if (!closed) sendRaw(0x9, Buffer.alloc(0));
  }, 25000);
  pingTimer.unref?.();

  const processBuffer = () => {
    while (!closed && buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_FRAME_PAYLOAD)) {
          close(1009, "Message too big");
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_PAYLOAD) {
        close(1009, "Message too big");
        return;
      }

      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + payloadLen) return;

      const maskKey = masked ? buffer.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
      buffer = buffer.subarray(offset + payloadLen);

      if (maskKey) {
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      if (opcode === 0x8) {
        close(1000);
        return;
      }
      if (opcode === 0x9) {
        sendRaw(0xa, payload);
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }

      if (opcode === 0x0) {
        if (fragmentedOpcode === null) continue;
        fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(fragments);
          const op = fragmentedOpcode;
          fragmentedOpcode = null;
          fragments = [];
          emitter.emit("message", op === 0x1 ? full.toString("utf8") : full);
        }
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (!fin) {
          fragmentedOpcode = opcode;
          fragments = [payload];
        } else {
          emitter.emit("message", opcode === 0x1 ? payload.toString("utf8") : payload);
        }
      }
    }
  };

  socket.on("data", (chunk) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk);
    processBuffer();
  });
  socket.on("close", cleanup);
  socket.on("error", cleanup);
  if (buffer.length) queueMicrotask(processBuffer);

  return {
    sendText,
    sendJson,
    close,
    isOpen: () => !closed && !socket.destroyed,
    on: (event, listener) => emitter.on(event, listener),
  };
}
