import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  OWNER_EMAIL,
  OWNER_PASSWORD,
  TEST_BOOTSTRAP_TOKEN,
  createTestContext,
  resetDatabase,
} from '../helpers/context.js';
import type { TestContext } from '../helpers/context.js';

describe('first-owner bootstrap', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext();
  });

  afterAll(async () => {
    await context.app.close();
  });

  beforeEach(async () => {
    await resetDatabase(context.database);
  });

  function bootstrap(token: string | undefined, email = OWNER_EMAIL, password = OWNER_PASSWORD) {
    return context.app.inject({
      method: 'POST',
      url: '/api/v1/bootstrap/owner',
      headers: token === undefined ? {} : { 'x-bootstrap-token': token },
      payload: { email, password },
    });
  }

  it('rejects a missing or wrong token', async () => {
    expect((await bootstrap(undefined)).statusCode).toBe(403);
    expect((await bootstrap('wrong-token-wrong-token-wrong-token-1234')).statusCode).toBe(403);
    const owners = await context.database.pool.query('select count(*)::int as count from owners');
    expect(owners.rows[0].count).toBe(0);
  });

  it('rejects weak passwords', async () => {
    const response = await bootstrap(TEST_BOOTSTRAP_TOKEN, OWNER_EMAIL, 'short');
    expect(response.statusCode).toBe(400);
  });

  it('creates the owner with an Argon2id hash and audits it', async () => {
    const response = await bootstrap(TEST_BOOTSTRAP_TOKEN, 'Owner@Example.Test');
    expect(response.statusCode).toBe(201);
    expect(response.json().owner.email).toBe('owner@example.test');
    expect(response.body).not.toContain(OWNER_PASSWORD);

    const stored = await context.database.pool.query('select email, password_hash from owners');
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0].password_hash.startsWith('$argon2id$')).toBe(true);
    expect(stored.rows[0].password_hash).not.toContain(OWNER_PASSWORD);

    const audit = await context.database.pool.query("select action from audit_logs where action = 'bootstrap.owner_created'");
    expect(audit.rows).toHaveLength(1);
  });

  it('disappears after the first owner exists', async () => {
    expect((await bootstrap(TEST_BOOTSTRAP_TOKEN)).statusCode).toBe(201);
    const second = await bootstrap(TEST_BOOTSTRAP_TOKEN, 'second@example.test');
    expect(second.statusCode).toBe(404);
    const owners = await context.database.pool.query('select count(*)::int as count from owners');
    expect(owners.rows[0].count).toBe(1);
  });

  it('allows exactly one owner under concurrent attempts', async () => {
    const responses = await Promise.all(
      [1, 2, 3, 4, 5].map((index) => bootstrap(TEST_BOOTSTRAP_TOKEN, `owner${index}@example.test`)),
    );
    const statuses = responses.map((response) => response.statusCode).sort();
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 404)).toHaveLength(4);
    const owners = await context.database.pool.query('select count(*)::int as count from owners');
    expect(owners.rows[0].count).toBe(1);
  });

  it('refuses to bootstrap when owners already exist without a bootstrap record', async () => {
    await context.database.pool.query(
      "insert into owners (email, password_hash) values ('legacy@example.test', 'not-a-real-hash')",
    );
    expect((await bootstrap(TEST_BOOTSTRAP_TOKEN)).statusCode).toBe(404);
  });
});

describe('bootstrap without a configured token', () => {
  it('does not exist', async () => {
    const context = await createTestContext({ BOOTSTRAP_TOKEN: '' });
    try {
      const response = await context.app.inject({
        method: 'POST',
        url: '/api/v1/bootstrap/owner',
        headers: { 'x-bootstrap-token': TEST_BOOTSTRAP_TOKEN },
        payload: { email: OWNER_EMAIL, password: OWNER_PASSWORD },
      });
      expect(response.statusCode).toBe(404);
    } finally {
      await context.app.close();
    }
  });
});
