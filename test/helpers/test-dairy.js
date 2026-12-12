import { once } from 'node:events';
import { after, before } from 'node:test';
import { openDb } from '../../server/db.js';
import { createApp } from '../../server/index.js';
import { seedDemo } from '../../server/seed.js';

// Each API suite owns its fixed-date database and HTTP server.
export function useTestDairy(options) {
  const db = openDb(':memory:');
  let server;
  before(async () => {
    process.env.DEMO_TODAY = '2026-11-28';
    seedDemo(db, process.env.DEMO_TODAY);
    server = createApp(db, options).listen(0, '127.0.0.1');
    await once(server, 'listening');
  });
  after(async () => {
    try {
      if (server) await server[Symbol.asyncDispose]();
    } finally {
      db.close();
    }
  });
  return {
    db,
    get base() { return `http://127.0.0.1:${server.address().port}`; },
  };
}
