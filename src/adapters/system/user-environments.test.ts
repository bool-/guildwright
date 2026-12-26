/** The environment names are random, stable per person, and survive a restart. */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { toUserId, type UserId } from '#core/ids';
import { sql } from '#core/sql';
import { manualClock } from '#adapters/system/clock';
import { createTestDb } from '#adapters/system/testdb';
import { createUserEnvironments } from '#adapters/system/user-environments';

function userId(raw: string): UserId {
  const r = toUserId(raw);
  assert.ok(r.ok);
  return r.value;
}

const ALICE = userId('111111111111111111');
const BOB = userId('222222222222222222');

test('a name says nothing about whose it is, and nobody can compute it from the id', () => {
  const first = createUserEnvironments({ db: createTestDb(), clock: manualClock() }).nameFor(ALICE);
  const second = createUserEnvironments({ db: createTestDb(), clock: manualClock() }).nameFor(ALICE);
  assert.match(first, /^user-[0-9a-f]{32}$/u);
  assert.notEqual(first, second, 'two bots give the same person different names, so it is not a hash');
});

test('one person keeps one name across restarts, and two people never share one', () => {
  const db = createTestDb();
  const name = createUserEnvironments({ db, clock: manualClock() }).nameFor(ALICE);
  const restarted = createUserEnvironments({ db, clock: manualClock() });
  assert.equal(restarted.nameFor(ALICE), name);
  assert.notEqual(restarted.nameFor(BOB), name);
});

test('a row the bot could not have written throws instead of paying from another environment', () => {
  const db = createTestDb();
  db.execute(sql`INSERT INTO ${db.table('user_environments')} (user_id, name, created_at_ms) VALUES (${ALICE}, ${'ai-agent2'}, ${0})`);
  assert.throws(() => createUserEnvironments({ db, clock: manualClock() }).nameFor(ALICE), /could not have made/u);
});
