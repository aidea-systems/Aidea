import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerAccessGuard } from './lib/access-guard.js';
import { ROUTE_ACCESS, type RouteAccess } from './route-access.js';

const lines = Object.entries(ROUTE_ACCESS);
const pathOf = (key: string): string => key.slice(key.indexOf(' ') + 1);

describe('the route access table', () => {
  it('asks every route of a venue at that venue', () => {
    const elsewhere = lines
      .filter(([key]) => pathOf(key).startsWith('/v1/business-units/:unitId/'))
      .filter(([, asked]) => asked.at !== 'unit' || asked.param !== 'unitId')
      .map(([key]) => key);

    expect(elsewhere).toEqual([]);
  });

  it('names, for a route asked at a venue, a parameter its path has', () => {
    const missing = lines
      .filter(([key, asked]) => asked.at === 'unit' && !pathOf(key).includes(`/:${asked.param}`))
      .map(([key]) => key);

    expect(missing).toEqual([]);
  });

  it('leaves only the two routes that say who the caller is open to anyone signed in', () => {
    expect(
      lines
        .filter(([, asked]) => asked.at === 'signed-in')
        .map(([key]) => key)
        .sort(),
    ).toEqual(['GET /v1/me', 'GET /whoami']);
  });

  it('asks every write of the ledger and of the organisation at the group', () => {
    const writes = lines.filter(
      ([key]) => !key.startsWith('GET ') && !pathOf(key).includes(':unitId'),
    );

    expect(writes.length).toBeGreaterThan(40);
    expect(writes.filter(([, asked]) => asked.at !== 'group').map(([key]) => key)).toEqual([]);
  });
});

/**
 * The boot check, on a small app of its own. No request is made, so no
 * database is needed. The real app's table against the real routes is
 * checked by every integration suite, each of which awaits `ready()`.
 */
describe('registerAccessGuard at start-up', () => {
  const SIGNED_IN: RouteAccess = { at: 'signed-in' };

  function appWith(routes: Record<string, RouteAccess>) {
    const app = Fastify();
    registerAccessGuard(app, { userDb: {} as never, routes });
    return app;
  }

  it('starts when every route has a line and every line a route', async () => {
    const app = appWith({ 'GET /a': SIGNED_IN, 'POST /a/:id': SIGNED_IN });
    app.get('/a', async () => 'a');
    app.post('/a/:id', async () => 'a');

    await expect(app.ready()).resolves.toBeDefined();
  });

  it('refuses to start with a route that has no line, and names it', async () => {
    const app = appWith({ 'GET /a': SIGNED_IN });
    app.get('/a', async () => 'a');
    app.post('/a', async () => 'a');
    app.get('/b/:id', async () => 'b');

    await expect(app.ready()).rejects.toThrow(
      /no line for route: {2}GET \/b\/:id\n {2}no line for route: {2}POST \/a$/,
    );
  });

  it('refuses to start with a line that names no route', async () => {
    const app = appWith({ 'GET /a': SIGNED_IN, 'GET /gone': SIGNED_IN });
    app.get('/a', async () => 'a');

    await expect(app.ready()).rejects.toThrow(/line names no route: GET \/gone$/);
  });

  it('covers routes registered in plugins below it', async () => {
    const app = appWith({});
    await app.register(async (child) => {
      child.get('/deep', async () => 'deep');
    });

    await expect(app.ready()).rejects.toThrow(/no line for route: {2}GET \/deep$/);
  });
});
