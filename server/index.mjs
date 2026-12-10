import { createServer } from 'node:http';
import { createApp } from './app.mjs';

let app;
let db;
const port = Number(process.env.PORT || 3000);
const server = createServer((req, res) => {
  if (app) return app(req, res);
  res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Retry-After': '5' });
  res.end(JSON.stringify({ error: 'Store Core is starting. Try again shortly.' }));
});
server.listen(port, '0.0.0.0', () => console.log('Store Core is listening on port ' + port));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(async () => {
    await db?.close();
    process.exit(0);
  }));
}
try {
  ({ app, db } = await createApp());
  console.log('Store Core database is ready.');
} catch (error) {
  console.error(error.code ? 'Startup failed: ' + error.code : error.message);
  server.close(() => process.exit(1));
}
