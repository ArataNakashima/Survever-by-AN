// survev.io リバースプロキシ（HTTP + WebSocket）
//
//   /               -> https://survev.io/            （クライアント本体・/api・/team_v2）
//   /_g/<host>/...  -> https://<host>/...            （na.survev.io 等のゲームサーバー。*.survev.io のみ許可）
//
// 環境変数
//   PORT           待ち受けポート（既定 8080）
//   UPSTREAM_HOST  転送先ドメイン（既定 survev.io）
//   MAX_WS_PER_IP  同一IPからの同時WebSocket上限（既定 8）
//   DEBUG=1        ログを詳細に出す

import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { WebSocketServer, WebSocket } from "ws";
import { makeRewriter } from "./rewrite.js";

const PORT = Number(process.env.PORT) || 8080;
const UPSTREAM = (process.env.UPSTREAM_HOST || "survev.io").toLowerCase();
const MAX_WS_PER_IP = Number(process.env.MAX_WS_PER_IP) || 8;
const DEBUG = process.env.DEBUG === "1";

const { rewriteText, rewriteLocation, resolveTarget } = makeRewriter(UPSTREAM);
const agent = new https.Agent({ keepAlive: true, maxSockets: 256 });
const log = (...a) => DEBUG && console.log(new Date().toISOString(), ...a);

const TEXT_TYPE = /text\/html|javascript|json|text\/css|text\/plain|xml/i;
const DROP_RES_HEADERS = [
  "content-security-policy",
  "content-security-policy-report-only",
  "strict-transport-security",
  "x-frame-options",
  "connection",
  "keep-alive",
];

/** プロキシ自身の公開URL情報（リバースプロキシ配下でも動くように） */
function publicInfo(req) {
  const first = (v) => (Array.isArray(v) ? v[0] : v || "").split(",")[0].trim();
  const proto = first(req.headers["x-forwarded-proto"]) || (req.socket.encrypted ? "https" : "http");
  const host = first(req.headers["x-forwarded-host"]) || req.headers.host || `localhost:${PORT}`;
  return { proto, host };
}

function clientIp(req) {
  const xff = req.headers["x-forwarded-for"];
  return (xff ? String(xff).split(",")[0].trim() : req.socket.remoteAddress) || "unknown";
}

function decode(buf, enc) {
  switch ((enc || "").toLowerCase()) {
    case "gzip": return zlib.gunzipSync(buf);
    case "br": return zlib.brotliDecompressSync(buf);
    case "deflate": return zlib.inflateSync(buf);
    default: return buf;
  }
}

function upstreamHeaders(req, target) {
  const h = { ...req.headers };
  for (const k of ["connection", "keep-alive", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-port"]) delete h[k];
  h.host = target.host;
  h["accept-encoding"] = "identity"; // 書き換えのため非圧縮で受け取る
  if (h.origin) h.origin = `https://${UPSTREAM}`;
  if (h.referer) h.referer = `https://${UPSTREAM}/`;
  // 元のクライアントIPを伝える（標準的なプロキシ動作）
  const prior = req.headers["x-forwarded-for"];
  h["x-forwarded-for"] = prior ? `${prior}` : req.socket.remoteAddress || "";
  return h;
}

function proxyHttp(req, res, target, pub) {
  const upReq = https.request(
    {
      host: target.host,
      port: 443,
      method: req.method,
      path: target.path,
      headers: upstreamHeaders(req, target),
      agent,
    },
    (up) => {
      const headers = { ...up.headers };
      for (const k of DROP_RES_HEADERS) delete headers[k];
      headers["x-robots-tag"] = "noindex, nofollow";

      if (headers.location) headers.location = rewriteLocation(String(headers.location), pub);
      if (headers["set-cookie"]) {
        headers["set-cookie"] = headers["set-cookie"].map((c) => {
          c = c.replace(/;\s*Domain=[^;]*/i, "");
          return pub.proto === "https" ? c : c.replace(/;\s*Secure/i, "");
        });
      }

      const type = String(headers["content-type"] || "");
      const noBody = req.method === "HEAD" || up.statusCode === 204 || up.statusCode === 304;
      if (noBody || !TEXT_TYPE.test(type)) {
        // 画像・音声・バイナリなどはそのままストリーム転送
        res.writeHead(up.statusCode, headers);
        up.pipe(res);
        return;
      }

      // テキスト系は全部受け取ってホスト名を書き換える
      const chunks = [];
      up.on("data", (c) => chunks.push(c));
      up.on("error", () => res.destroy());
      up.on("end", () => {
        try {
          const raw = decode(Buffer.concat(chunks), headers["content-encoding"]);
          let body = Buffer.from(rewriteText(raw.toString("utf8"), pub), "utf8");
          delete headers["content-encoding"];
          delete headers["transfer-encoding"];
          headers.vary = "Accept-Encoding";
          if (/\bgzip\b/.test(String(req.headers["accept-encoding"] || ""))) {
            body = zlib.gzipSync(body);
            headers["content-encoding"] = "gzip";
          }
          headers["content-length"] = body.length;
          res.writeHead(up.statusCode, headers);
          res.end(body);
        } catch (err) {
          log("rewrite error", target.host + target.path, err);
          res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
          res.end("Bad gateway (rewrite failed)");
        }
      });
    },
  );

  upReq.setTimeout(30_000, () => upReq.destroy(new Error("upstream timeout")));
  upReq.on("error", (err) => {
    log("upstream error", target.host + target.path, err.message);
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end("Bad gateway");
  });
  req.pipe(upReq);
}

const server = http.createServer((req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end("ok");
  }
  if (req.url === "/robots.txt") {
    res.writeHead(200, { "content-type": "text/plain" });
    return res.end("User-agent: *\nDisallow: /\n");
  }
  const target = resolveTarget(req.url || "/");
  if (!target) {
    res.writeHead(403, { "content-type": "text/plain" });
    return res.end("Forbidden");
  }
  log(req.method, req.url, "->", target.host + target.path);
  proxyHttp(req, res, target, publicInfo(req));
});

// ---------------------------------------------------------------- WebSocket
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
const wsPerIp = new Map();

const safeCode = (c) =>
  c >= 1000 && c <= 4999 && ![1004, 1005, 1006, 1015].includes(c) ? c : 1000;

server.on("upgrade", (req, socket, head) => {
  const target = resolveTarget(req.url || "/");
  const ip = clientIp(req);
  if (!target) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    return socket.destroy();
  }
  if ((wsPerIp.get(ip) || 0) >= MAX_WS_PER_IP) {
    socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
    return socket.destroy();
  }

  wss.handleUpgrade(req, socket, head, (client) => {
    wsPerIp.set(ip, (wsPerIp.get(ip) || 0) + 1);
    log("WS open", ip, target.host + target.path);

    const upstream = new WebSocket(`wss://${target.host}${target.path}`, {
      headers: {
        origin: `https://${UPSTREAM}`,
        "user-agent": req.headers["user-agent"] || "Mozilla/5.0",
        "x-forwarded-for": String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || ""),
      },
      perMessageDeflate: false,
    });

    const pending = []; // 上流への接続完了前に届いたメッセージ
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const n = (wsPerIp.get(ip) || 1) - 1;
      n <= 0 ? wsPerIp.delete(ip) : wsPerIp.set(ip, n);
    };

    upstream.on("open", () => {
      for (const [d, bin] of pending) upstream.send(d, { binary: bin });
      pending.length = 0;
    });
    client.on("message", (data, isBinary) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
      else if (upstream.readyState === WebSocket.CONNECTING && pending.length < 256) pending.push([data, isBinary]);
    });
    upstream.on("message", (data, isBinary) => {
      if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
    });

    client.on("close", (code, reason) => {
      release();
      if (upstream.readyState <= WebSocket.OPEN) upstream.close(safeCode(code), reason);
    });
    upstream.on("close", (code, reason) => {
      release();
      if (client.readyState <= WebSocket.OPEN) client.close(safeCode(code), reason);
    });
    upstream.on("unexpected-response", (_r, res) => {
      log("WS upstream rejected", res.statusCode, target.host + target.path);
      client.close(1013, "upstream rejected");
    });
    upstream.on("error", (err) => {
      log("WS upstream error", err.message);
      client.terminate();
    });
    client.on("error", () => upstream.terminate());
  });
});

server.on("connection", (s) => s.setNoDelay(true)); // ゲームの遅延を減らす
server.listen(PORT, () => console.log(`survev proxy listening on :${PORT} -> https://${UPSTREAM}`));
