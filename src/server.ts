import "reflect-metadata";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import fs from "node:fs";

// Configure Termix backend environment BEFORE importing any Termix modules
const appDataDir = process.env.ACDE_APP_DATA || path.join(process.cwd(), "data");
fs.mkdirSync(appDataDir, { recursive: true });

process.env.DATA_DIR = appDataDir;
process.env.VERSION = process.env.VERSION || "2.8.0";
process.env.NODE_ENV = "production";
process.env.ENABLE_SSL = "false";
process.env.ENABLE_GUACAMOLE = "false";
process.env.PORT = process.env.PORT || "3000";

const PROXY_PORT = Number(process.env.PORT) || 3000;
const SOCKETS_DIR = process.env.ACDE_APP_SOCKETS || "";

// Redirect internal loopback connections from Termix sub-services (e.g. tunnel,
// metrics, dashboard calling http://127.0.0.1:30001) to the AF_UNIX sockets
// created by acde-listen.js so inter-service calls work without TCP ports.
if (SOCKETS_DIR) {
  const origConnect = net.Socket.prototype.connect as (
    this: net.Socket,
    ...args: unknown[]
  ) => net.Socket;

  (net.Socket.prototype as unknown as { connect: (...args: unknown[]) => net.Socket }).connect =
    function patchedConnect(this: net.Socket, ...args: unknown[]): net.Socket {
      let opts: Record<string, unknown> | null = null;
      let cb: unknown;

      if (Array.isArray(args[0])) {
        opts = args[0][0] as Record<string, unknown>;
        cb = args[0][1];
      } else if (typeof args[0] === "object" && args[0] !== null) {
        opts = args[0] as Record<string, unknown>;
        cb = args[1];
      }

      if (opts && !opts.path && opts.port) {
        const portNum = Number(opts.port);
        const host = String(opts.host || "127.0.0.1");
        const isLoopback =
          host === "127.0.0.1" || host === "localhost" || host === "::1";
        if (isLoopback && portNum >= 30001 && portNum <= 30012) {
          const sockPath = path.join(SOCKETS_DIR, `${portNum}.sock`);
          if (fs.existsSync(sockPath)) {
            const nextOpts = { ...opts, path: sockPath };
            delete nextOpts.port;
            delete nextOpts.host;
            delete nextOpts.family;
            if (Array.isArray(args[0])) {
              return origConnect.call(this, [nextOpts, cb]);
            }
            return cb
              ? origConnect.call(this, nextOpts, cb)
              : origConnect.call(this, nextOpts);
          }
        }
      }

      return origConnect.apply(this, args);
    };
}

interface RouteTarget {
  port: number;
  rewritePath?: (url: string) => string;
}

function resolveRoute(rawUrl: string): RouteTarget {
  const qIndex = rawUrl.indexOf("?");
  const pathname = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
  const query = qIndex === -1 ? "" : rawUrl.slice(qIndex);

  // WebSocket routes (strip prefix like nginx proxy_pass ...:port/)
  if (pathname.startsWith("/ssh/websocket")) {
    const rest = pathname.slice("/ssh/websocket".length) || "/";
    return { port: 30002, rewritePath: () => `${rest}${query}` };
  }
  if (pathname.startsWith("/guacamole/websocket")) {
    const rest = pathname.slice("/guacamole/websocket".length) || "/";
    return { port: 30008, rewritePath: () => `${rest}${query}` };
  }
  if (pathname.startsWith("/docker/console")) {
    const rest = pathname.slice("/docker/console".length) || "/";
    return { port: 30009, rewritePath: () => `${rest}${query}` };
  }

  // File manager routes -> 30004 (except recent/pinned/shortcuts which go to 30001)
  if (
    pathname.startsWith("/host/file_manager/recent") ||
    pathname.startsWith("/host/file_manager/pinned") ||
    pathname.startsWith("/host/file_manager/shortcuts")
  ) {
    return { port: 30001 };
  }
  if (
    pathname.startsWith("/ssh/file_manager") ||
    pathname.startsWith("/host/file_manager/ssh") ||
    pathname.startsWith("/host/file_manager/sudo-password")
  ) {
    return { port: 30004 };
  }

  // Tunnel routes -> 30003
  if (
    pathname.startsWith("/host/tunnel") ||
    pathname.startsWith("/ssh/tunnel")
  ) {
    return { port: 30003 };
  }

  // Metrics / status routes -> 30005
  if (
    pathname.startsWith("/status") ||
    pathname.startsWith("/metrics") ||
    pathname === "/refresh" ||
    pathname === "/host-updated" ||
    pathname.startsWith("/host-metrics") ||
    pathname.startsWith("/proxmox-stats") ||
    pathname.startsWith("/global-settings")
  ) {
    return { port: 30005 };
  }

  // Dashboard routes -> 30006
  if (
    pathname.startsWith("/uptime") ||
    pathname.startsWith("/activity") ||
    pathname.startsWith("/service-links")
  ) {
    return { port: 30006 };
  }

  // Docker API -> 30007
  if (pathname.startsWith("/docker")) {
    return { port: 30007 };
  }

  // Tmux monitor -> 30010
  if (pathname.startsWith("/tmux_monitor")) {
    return { port: 30010 };
  }

  // Homepage -> 30012
  if (pathname.startsWith("/homepage")) {
    return { port: 30012 };
  }

  // Default: main API / DB server -> 30001
  return { port: 30001 };
}

function getUpstreamConnectOptions(port: number): net.NetConnectOpts {
  if (SOCKETS_DIR) {
    return { path: path.join(SOCKETS_DIR, `${port}.sock`) };
  }
  return { host: "127.0.0.1", port };
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function extractJwtToken(req: http.IncomingMessage): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    for (const part of cookieHeader.split(";")) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k === "jwt") return decodeURIComponent(v);
    }
  }
  return null;
}

async function handleDopameApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (!pathname.startsWith("/api/dopame/")) return false;

  const sendJson = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };

  if (req.method !== "POST") {
    sendJson(405, { error: "Method not allowed" });
    return true;
  }

  try {
    const token = extractJwtToken(req);
    if (!token) {
      sendJson(401, { error: "Authentication required" });
      return true;
    }

    const { AuthManager } = await import(
      "../.work/upstream/src/backend/utils/auth-manager.js"
    );
    const verified = await AuthManager.getInstance().verifyJWTToken(token);
    if (!verified || !verified.userId) {
      sendJson(401, { error: "Invalid or expired session" });
      return true;
    }

    const body = await readJsonBody(req);
    const hostId = Number(body.hostId);
    if (!Number.isInteger(hostId) || hostId <= 0) {
      sendJson(400, { error: "Invalid hostId" });
      return true;
    }

    const { resolveHostById } = await import(
      "../.work/upstream/src/backend/hosts/host-resolver.js"
    );
    const resolved = await resolveHostById(hostId, verified.userId);
    if (!resolved) {
      sendJson(404, { error: "Host not found" });
      return true;
    }

    const { Client } = await import("ssh2");

    const connectSsh = () =>
      new Promise<InstanceType<typeof Client>>((resolve, reject) => {
        const client = new Client();
        const timer = setTimeout(() => {
          client.end();
          reject(new Error("SSH connection timed out"));
        }, 15000);

        client
          .on("ready", () => {
            clearTimeout(timer);
            resolve(client);
          })
          .on("error", (err) => {
            clearTimeout(timer);
            reject(err);
          })
          .connect({
            host: resolved.ip,
            port: resolved.port || 22,
            username: resolved.username,
            password: resolved.password || undefined,
            privateKey: resolved.key || undefined,
            passphrase: resolved.keyPassword || undefined,
            readyTimeout: 15000,
          });
      });

    if (pathname === "/api/dopame/ssh-exec") {
      const command =
        typeof body.command === "string" ? body.command.trim() : "";
      if (!command) {
        sendJson(400, { error: "Missing command" });
        return true;
      }

      const client = await connectSsh();
      try {
        const result = await new Promise<{
          stdout: string;
          stderr: string;
          exitCode: number;
        }>((resolve, reject) => {
          client.exec(command, (err, stream) => {
            if (err) return reject(err);
            let stdout = "";
            let stderr = "";
            stream.on("data", (d: Buffer) => {
              stdout += d.toString("utf8");
            });
            stream.stderr.on("data", (d: Buffer) => {
              stderr += d.toString("utf8");
            });
            stream.on("close", (code: number | null) => {
              resolve({ stdout, stderr, exitCode: code ?? 0 });
            });
          });
        });
        sendJson(200, result);
      } finally {
        client.end();
      }
      return true;
    }

    if (pathname === "/api/dopame/sftp-list") {
      const remotePath =
        typeof body.path === "string" && body.path.trim()
          ? body.path.trim()
          : ".";
      const client = await connectSsh();
      try {
        const files = await new Promise<
          Array<{ name: string; type: string; size: number }>
        >((resolve, reject) => {
          client.sftp((err, sftp) => {
            if (err) return reject(err);
            sftp.readdir(remotePath, (readErr, list) => {
              if (readErr) return reject(readErr);
              resolve(
                list.map((entry) => ({
                  name: entry.filename,
                  type: entry.longname.startsWith("d") ? "directory" : "file",
                  size: entry.attrs.size,
                })),
              );
            });
          });
        });
        sendJson(200, { path: remotePath, files });
      } finally {
        client.end();
      }
      return true;
    }

    sendJson(404, { error: "Unknown Dopame API endpoint" });
    return true;
  } catch (err) {
    sendJson(500, {
      error: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}

// Start Termix backend services
const backendPromise = import(
  "../.work/upstream/src/backend/starter.js"
).then((mod) => mod.backendReady);

const proxyServer = http.createServer(async (req, res) => {
  const rawUrl = req.url || "/";
  const pathname = rawUrl.split("?")[0] || "/";

  // Wait for Termix backend initialization before forwarding requests
  try {
    await backendPromise;
  } catch (err) {
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        error: "Backend initialization failed",
        details: err instanceof Error ? err.message : String(err),
      }),
    );
    return;
  }

  if (await handleDopameApi(req, res, pathname)) {
    return;
  }

  const route = resolveRoute(rawUrl);
  const targetPath = route.rewritePath ? route.rewritePath(rawUrl) : rawUrl;

  const headers: http.OutgoingHttpHeaders = { ...req.headers };
  headers.host = `127.0.0.1:${route.port}`;

  const reqOpts: http.RequestOptions = SOCKETS_DIR
    ? {
        socketPath: path.join(SOCKETS_DIR, `${route.port}.sock`),
        method: req.method,
        path: targetPath,
        headers,
      }
    : {
        host: "127.0.0.1",
        port: route.port,
        method: req.method,
        path: targetPath,
        headers,
      };

  const proxyReq = http.request(reqOpts, (proxyRes) => {
    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: `Upstream service (port ${route.port}) unavailable`,
          details: err.message,
        }),
      );
    }
  });

  req.pipe(proxyReq);
});

proxyServer.on("upgrade", async (req, clientSocket, head) => {
  try {
    await backendPromise;
  } catch {
    clientSocket.destroy();
    return;
  }

  const rawUrl = req.url || "/";
  const route = resolveRoute(rawUrl);
  const targetPath = route.rewritePath ? route.rewritePath(rawUrl) : rawUrl;
  const connectOpts = getUpstreamConnectOptions(route.port);

  const upstreamSocket = net.connect(connectOpts, () => {
    const rawHeaders: string[] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      const v = req.rawHeaders[i + 1];
      if (k.toLowerCase() === "host") {
        rawHeaders.push(`Host: 127.0.0.1:${route.port}`);
      } else {
        rawHeaders.push(`${k}: ${v}`);
      }
    }
    const reqLine = `${req.method || "GET"} ${targetPath} HTTP/${req.httpVersion || "1.1"}\r\n`;
    upstreamSocket.write(reqLine + rawHeaders.join("\r\n") + "\r\n\r\n");
    if (head && head.length > 0) {
      upstreamSocket.write(head);
    }
    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });

  upstreamSocket.on("error", () => clientSocket.destroy());
  clientSocket.on("error", () => upstreamSocket.destroy());
});

proxyServer.listen(PROXY_PORT, "127.0.0.1", () => {
  console.log(`[termix-dopame] proxy listening on port ${PROXY_PORT}`);
});
