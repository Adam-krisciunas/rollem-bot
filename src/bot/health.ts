import { createServer, type Server } from 'node:http';

/**
 * Starts a tiny zero-dependency HTTP health-check server so free/low-cost
 * cloud hosts (Render, Fly.io, Railway, Koyeb) can verify the container is alive.
 */
export function startHealthServer(
  port: number,
  isReady: () => boolean,
): Server | null {
  if (!Number.isFinite(port) || port <= 0) {
    return null;
  }

  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    if (req.url === '/healthz') {
      // Railway uses this route to decide whether to promote a release.
      const ready = isReady();
      res.statusCode = ready ? 200 : 503;
      res.end(JSON.stringify({ ok: ready, ready }));
      return;
    }
    if (req.url === '/' || req.url === '/health') {
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`[rollem-bot] Health server listening on port ${port}`);
  });

  return server;
}
