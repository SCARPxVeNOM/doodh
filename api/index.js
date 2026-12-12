// Vercel entry point: the same Express app as `docker compose up`, run as one serverless function.
// Vercel functions have no lasting disk, so each running instance keeps its own demo database in
// /tmp, empty unless demo seeding is explicitly enabled. Fine for a public demo link; the real deployment
// (one family, shared phones) is the Docker container with its data volume.
import { openDb } from '../server/db.js';
import { seedDemo } from '../server/seed.js';
import { createApp } from '../server/index.js';

const db = openDb(process.env.DB_PATH || '/tmp/dairysathi.db');
if (db.prepare('SELECT COUNT(*) n FROM customers').get().n === 0 && process.env.SEED_DEMO === 'true') seedDemo(db);

// Reset controls are for the disposable dataset. Custom database paths require explicit opt-in.
const demoTools = process.env.DEMO_TOOLS === 'true' ||
  (process.env.DEMO_TOOLS == null && !process.env.DB_PATH && process.env.SEED_DEMO === 'true');
export default createApp(db, { demoTools });
