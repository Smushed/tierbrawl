import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { FirestoreStore } from './store/firestoreStore.js';
import { MemoryStore } from './store/memoryStore.js';

const config = loadConfig();
const store =
  config.storageMode === 'firestore'
    ? new FirestoreStore(config.gcpProjectId)
    : new MemoryStore();

const app = createApp({ config, store });

// In local dev auth mode, bind strictly to loopback so LAN peers cannot reach local auth endpoints
const listenHost = config.authMode === 'local' ? '127.0.0.1' : '0.0.0.0';
const server = app.listen(config.port, listenHost, () => {
  if (process.env.NODE_ENV !== 'test') {
    process.stdout.write(
      `${JSON.stringify({
        severity: 'INFO',
        event: 'server.started',
        service: 'tierbrawl',
        host: listenHost,
        port: config.port,
        storageMode: config.storageMode,
        authMode: config.authMode,
        appOrigin: config.appOrigin,
      })}\n`
    );
  }
});

function shutdown(signal: string): void {
  server.close(() => {
    if (process.env.NODE_ENV !== 'test') {
      process.stdout.write(
        `${JSON.stringify({ severity: 'INFO', event: 'server.stopped', signal })}\n`
      );
    }
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
