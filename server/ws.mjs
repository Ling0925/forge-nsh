import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD = 2 * 1024 * 1024;
const MAX_WRITE_QUEUE = 4 * 1024 * 1024;
const PING_INTERVAL_MS = 15000;
const EMPTY = Buffer.alloc(0);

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
  let buffer = EMPTY;
  let bufferedBytes = 0;
  let fragmentedOpcode = null;
  let fragments = EMPTY;
  let fragmentBytes = 0;
  let unansweredPings = 0;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(pingTimer);
    buffer = fragments = EMPTY;
    bufferedBytes = fragmentBytes = 0;
    emitter.emit("close");
  };

  const terminate = () => {
    socket.destroy();
    cleanup();
  };

  const sendRaw = (opcode, payload) => {
    if (closed || socket.destroyed || !socket.writable) return false;
    if (socket.writableLength + payload.length + 10 > MAX_WRITE_QUEUE) {
      terminate();
      return false;
    }
    try {
      socket.write(encodeFrame(opcode, payload));
      return true;
    } catch {
      terminate();
      return false;
    }
  };

  const sendText = (text) => sendRaw(0x1, Buffer.from(String(text), "utf8"));
  const sendJson = (value) => sendText(JSON.stringify(value));
  const finish = (payload) => {
    if (sendRaw(0x8, payload)) {
      // Flush the close frame, then release the socket even if the peer never ends its side.
      const timeout = setTimeout(() => socket.destroy(), 1000);
      timeout.unref?.();
      socket.once("close", () => clearTimeout(timeout));
      socket.end(() => socket.destroy());
    } else if (!closed) {
      socket.destroy();
    }
    cleanup();
  };
  const close = (code = 1000, reason = "") => {
    if (closed) return;
    const bytes = Buffer.from(reason, "utf8");
    let len = Math.min(bytes.length, 123);
    while (len < bytes.length && (bytes[len] & 0xc0) === 0x80) len -= 1;
    const payload = Buffer.alloc(2 + len);
    payload.writeUInt16BE(code, 0);
    bytes.copy(payload, 2, 0, len);
    finish(payload);
  };

  const pingTimer = setInterval(() => {
    if (unansweredPings >= 2) terminate();
    else if (sendRaw(0x9, EMPTY)) unansweredPings += 1;
  }, PING_INTERVAL_MS);
  pingTimer.unref?.();

  const emitMessage = (opcode, payload) => {
    if (opcode === 0x1 && !isUtf8(payload)) {
      close(1007, "Invalid UTF-8");
      return;
    }
    emitter.emit("message", opcode === 0x1 ? payload.toString("utf8") : payload);
  };

  const processBuffer = () => {
    let cursor = 0;
    while (!closed && bufferedBytes - cursor >= 2) {
      const b0 = buffer[cursor];
      const b1 = buffer[cursor + 1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const control = opcode >= 0x8;
      let payloadLen = b1 & 0x7f;
      let offset = cursor + 2;

      if (!(b1 & 0x80) || (b0 & 0x70) ||
          ![0x0, 0x1, 0x2, 0x8, 0x9, 0xa].includes(opcode) ||
          (control && (!fin || payloadLen > 125)) ||
          (!control && ((opcode === 0) !== (fragmentedOpcode !== null)))) {
        return close(1002, "Invalid frame");
      }
      if (payloadLen === 126) {
        if (bufferedBytes < offset + 2) break;
        payloadLen = buffer.readUInt16BE(offset);
        offset += 2;
        if (payloadLen < 126) return close(1002, "Invalid frame length");
      } else if (payloadLen === 127) {
        if (bufferedBytes < offset + 8) break;
        const bigLen = buffer.readBigUInt64BE(offset);
        if (bigLen < 65536n || (bigLen >> 63n)) return close(1002, "Invalid frame length");
        if (bigLen > BigInt(MAX_PAYLOAD)) return close(1009, "Message too big");
        payloadLen = Number(bigLen);
        offset += 8;
      }
      if (payloadLen + (opcode === 0 ? fragmentBytes : 0) > MAX_PAYLOAD) {
        return close(1009, "Message too big");
      }

      const end = offset + 4 + payloadLen;
      if (bufferedBytes < end) break;
      const payload = buffer.subarray(offset + 4, end);
      for (let i = 0; i < payload.length; i += 1) {
        payload[i] ^= buffer[offset + (i & 3)];
      }
      cursor = end;

      if (opcode === 0x8) {
        if (payloadLen === 1) return close(1002, "Invalid close payload");
        if (payloadLen >= 2) {
          const code = payload.readUInt16BE();
          if (code < 1000 || code >= 5000 ||
              (code > 1014 && code < 3000) || [1004, 1005, 1006].includes(code)) {
            return close(1002, "Invalid close code");
          }
          if (!isUtf8(payload.subarray(2))) return close(1007, "Invalid UTF-8");
        }
        return finish(payload);
      }
      if (opcode === 0x9) {
        sendRaw(0xa, payload);
      } else if (opcode === 0xa) {
        unansweredPings = 0;
      } else if (opcode === 0 || !fin) {
        if (opcode !== 0) fragmentedOpcode = opcode;
        const length = fragmentBytes + payloadLen;
        if (length > fragments.length) {
          const next = Buffer.allocUnsafe(Math.min(MAX_PAYLOAD, Math.max(length, fragments.length * 2, 256)));
          fragments.copy(next, 0, 0, fragmentBytes);
          fragments = next;
        }
        payload.copy(fragments, fragmentBytes);
        fragmentBytes = length;
        if (fin) {
          const full = Buffer.from(fragments.subarray(0, fragmentBytes));
          const op = fragmentedOpcode;
          fragmentedOpcode = null;
          fragments = EMPTY;
          fragmentBytes = 0;
          emitMessage(op, full);
        }
      } else {
        emitMessage(opcode, opcode === 0x2 ? Buffer.from(payload) : payload);
      }
    }
    if (closed || cursor === 0) return;
    bufferedBytes -= cursor;
    if (!bufferedBytes) buffer = EMPTY;
    else if (bufferedBytes < buffer.length / 4) {
      buffer = Buffer.from(buffer.subarray(cursor, cursor + bufferedBytes));
    } else {
      buffer.copyWithin(0, cursor, cursor + bufferedBytes);
    }
  };

  const receive = (chunk) => {
    if (closed) return;
    const length = bufferedBytes + chunk.length;
    if (length > buffer.length) {
      const next = Buffer.allocUnsafe(Math.max(length, Math.min(MAX_PAYLOAD + 14, buffer.length * 2)));
      buffer.copy(next, 0, 0, bufferedBytes);
      buffer = next;
    }
    chunk.copy(buffer, bufferedBytes);
    bufferedBytes = length;
    processBuffer();
  };
  socket.on("data", receive);
  socket.on("end", terminate);
  socket.on("close", cleanup);
  socket.on("error", terminate);
  if (head?.length) queueMicrotask(() => receive(head));

  return {
    sendText,
    sendJson,
    close,
    isOpen: () => !closed && !socket.destroyed,
    on: (event, listener) => emitter.on(event, listener),
  };
}
