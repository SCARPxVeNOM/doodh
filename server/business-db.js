import path from 'node:path';
import { openDb } from './db.js';

const businessIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function businessDbPath(directory, businessId) {
  if (typeof businessId !== 'string' || businessId.length !== 36 || !businessIdPattern.test(businessId)) {
    throw new Error('Invalid business ID.');
  }
  return path.resolve(directory, businessId + '.sqlite');
}

// The caller supplies the business ID from the authenticated membership.
export function createBusinessDbResolver(directory) {
  const root = path.resolve(directory);
  const connections = new Map();
  let closed = false;
  return {
    resolve(businessId) {
      if (closed) throw new Error('Business database resolver is closed.');
      if (!connections.has(businessId)) {
        connections.set(businessId, openDb(businessDbPath(root, businessId)));
      }
      return connections.get(businessId);
    },
    close() {
      closed = true;
      for (const [id, db] of connections) {
        db.close();
        connections.delete(id);
      }
    },
  };
}
