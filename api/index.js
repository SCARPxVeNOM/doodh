// Vercel entry point: the same Express app as `docker compose up`, run as one serverless function.
// Vercel functions have no lasting disk, so each running instance keeps its own demo database in
// /tmp, loaded with demo data when it starts. Fine for a public demo link; the real deployment
// (one family, shared phones) is the Docker container with its data volume.
import { openDb } from '../server/db.js';
import { seedDemo } from '../server/seed.js';
import { createApp } from '../server/index.js';

const db = openDb(process.env.DB_PATH || '/tmp/dairysathi.db');
if (db.prepare('SELECT COUNT(*) n FROM customers').get().n === 0 && process.env.SEED_DEMO !== 'false') seedDemo(db);

export default createApp(db);
