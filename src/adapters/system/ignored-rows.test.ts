/**
 * THE BOOT WARNING ABOUT ROWS THAT NO LONGER COUNT, over the real access and settings adapters and
 * the real repository port, wired as `main.ts` wires them. That main calls it is pinned in
 * `src/main.test.ts`.
 */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { toGuildId, toUserId, type GuildId, type UserId } from '#core/ids';
import type { CatalogPermission, CatalogPort } from '#core/ports';
import { REPO_TARGET_SETTING, createReposPort, repoTargetReader } from '#core/ports/repos';
import { fakeRecordingLogger, fakeRepoSet } from '#testing/fakes';
import { createAccess, fallbacksFromCatalog, operatorGrantedFromCatalog } from '#adapters/system/access';
import { manualClock } from '#adapters/system/clock';
import { warnIgnoredRows } from '#adapters/system/ignored-rows';
import { silentLogger } from '#adapters/system/logger';
import { createSettings } from '#adapters/system/settings';
import { createTestDb } from '#adapters/system/testdb';

function guild(raw: string): GuildId {
  const r = toGuildId(raw);
  if (!r.ok) throw new Error('fixture');
  return r.value;
}
function user(raw: string): UserId {
  const r = toUserId(raw);
  if (!r.ok) throw new Error('fixture');
  return r.value;
}

const OPERATOR = user('200000000000000001');
const MANAGER = user('200000000000000002');
const SECOND_ACCOUNT = user('200000000000000003');
const DELEGATE = user('200000000000000004');
const HERS = guild('100000000000000001');
const OURS = guild('100000000000000002');
const DELEGATED = guild('100000000000000003');
const UNSIGNED = guild('100000000000000004');

const KEYS: readonly CatalogPermission[] = [
  { moduleId: 'builder', key: 'approve', permKey: 'builder.approve', summary: 's', fallback: 'nobody', grantableBy: 'operator' },
  { moduleId: 'repos', key: 'manage', permKey: 'repos.manage', summary: 's', fallback: 'nobody', grantableBy: 'operator' },
];
const catalog: CatalogPort = { modules: () => [], commands: () => [], permissions: () => KEYS, health: async () => [] };

test('boot names every grant and every link that stopped counting, and nothing that still counts', () => {
  const db = createTestDb();
  const clock = manualClock();
  const settings = createSettings({ db, clock, logger: silentLogger() });
  const deps = { db, clock, logger: silentLogger(), settings, fallbacks: fallbacksFromCatalog(catalog), operatorId: OPERATOR };
  // As the previous release left it: the manager of HERS granted both keys to a second account.
  const before = createAccess({ ...deps, operatorGranted: () => false });
  assert.ok(before.grantByKey(HERS, 'builder.approve', { kind: 'user', id: SECOND_ACCOUNT }, MANAGER).ok);
  assert.ok(before.grantByKey(HERS, 'repos.manage', { kind: 'user', id: SECOND_ACCOUNT }, MANAGER).ok);

  const access = createAccess({ ...deps, operatorGranted: operatorGrantedFromCatalog(catalog) });
  assert.ok(access.grantByKey(OURS, 'builder.approve', { kind: 'user', id: DELEGATE }, OPERATOR).ok);
  assert.ok(access.grantByKey(DELEGATED, 'repos.manage', { kind: 'user', id: DELEGATE }, OPERATOR).ok);
  settings.set(HERS, REPO_TARGET_SETTING, { key: 'events', linkedBy: SECOND_ACCOUNT });
  settings.set(OURS, REPO_TARGET_SETTING, { key: 'events', linkedBy: OPERATOR });
  settings.set(DELEGATED, REPO_TARGET_SETTING, { key: 'events', linkedBy: DELEGATE });
  settings.set(UNSIGNED, REPO_TARGET_SETTING, { key: 'main' });

  const set = fakeRepoSet([
    { key: 'main', owner: 'acme', repo: 'bot-modules', isDefault: true },
    { key: 'events', owner: 'acme', repo: 'events-modules', isDefault: false },
  ]);
  const repos = createReposPort(set, repoTargetReader(settings, (g, by) => access.userHolds(g, 'repos.manage', by)));
  assert.deepEqual([HERS, OURS, DELEGATED, UNSIGNED].map((g) => repos.target(g).kind), ['ignored', 'mapped', 'mapped', 'ignored']);

  const warned = (): readonly string[] => {
    const logger = fakeRecordingLogger();
    warnIgnoredRows({ access, settings, repos, logger });
    assert.ok(logger.lines.every((l) => l.level === 'warn'));
    return logger.lines.map((l) => {
      const what = /a grant of (\S+) no longer counts/u.exec(l.msg)?.[1] ?? (l.msg.startsWith('a /repo use link no longer counts') ? 'link' : l.msg);
      return `${what} ${String(l.fields['guildId'])} ${String(l.fields['subject'] ?? l.fields['linkedBy'])}`;
    }).sort();
  };
  assert.deepEqual(warned(), [
    `builder.approve ${HERS} user:${SECOND_ACCOUNT}`,
    `link ${HERS} ${SECOND_ACCOUNT}`,
    `link ${UNSIGNED} unknown`,
    `repos.manage ${HERS} user:${SECOND_ACCOUNT}`,
  ]);

  // A LINK DOES NOT OUTLIVE ITS AUTHOR'S GRANT.
  assert.ok(access.revokeByKey(DELEGATED, 'repos.manage', { kind: 'user', id: DELEGATE }).ok);
  assert.equal(repos.target(DELEGATED).kind, 'ignored');
  assert.ok(warned().includes(`link ${DELEGATED} ${DELEGATE}`));
});

test('the operator\'s own link counts even with the repos module switched off, when no module declares the key', () => {
  const db = createTestDb();
  const clock = manualClock();
  const settings = createSettings({ db, clock, logger: silentLogger() });
  const access = createAccess({ db, clock, logger: silentLogger(), settings, fallbacks: () => undefined, operatorId: OPERATOR, operatorGranted: () => false });
  assert.equal(access.userHolds(OURS, 'repos.manage', OPERATOR), true);
  assert.equal(access.userHolds(OURS, 'repos.manage', DELEGATE), false);
  assert.equal(access.userHolds(OURS, 'repos.manage', 'not an id'), false);
});
