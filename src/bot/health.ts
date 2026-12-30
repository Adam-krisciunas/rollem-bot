import { createServer, type Server } from 'node:http';

/**
 * Starts a tiny zero-dependency HTTP health-check server so free/low-cost
 * cloud hosts (Render, Fly.io, Railway, Koyeb) can verify the container is alive.
 */
export function startHealthServer(
  port: number,
  getStatus: () => { ready: boolean; guilds: number; uptimeSec: number },
): Server | null {
  if (!Number.isFinite(port) || port <= 0) {
    return null;
  }

  const server = createServer((req, res) => {
    if (req.url === '/' || req.url === '/health' || req.url === '/healthz') {
      const status = getStatus();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, ...status }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`[rollem-bot] Health server listening on port ${port}`);
  });

  return server;
}
