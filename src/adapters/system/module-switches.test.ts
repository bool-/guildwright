/** The switches over the REAL settings adapter, so what is asserted is what a restart would read. */

import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';

import { toGuildId, type GuildId } from '#core/ids';
import { manualClock } from '#adapters/system/clock';
import { silentLogger } from '#adapters/system/logger';
import { createModuleSwitches, type ModuleSwitches } from '#adapters/system/module-switches';
import { createSettings } from '#adapters/system/settings';
import { createTestDb } from '#adapters/system/testdb';

function guild(raw: string): GuildId {
  const r = toGuildId(raw);
  if (!r.ok) throw new Error('fixture');
  return r.value;
}
const HOME = guild('100000000000000001');
const FRIEND = guild('100000000000000002');
const LATER = guild('100000000000000003');

function rig(syncs = true): { readonly synced: GuildId[]; boot(modules?: readonly string[]): ModuleSwitches } {
  const db = createTestDb();
  const synced: GuildId[] = [];
  return {
    synced,
    /** A process start: nothing carries over but the database. */
    boot: (modules = ['calc', 'tags']) =>
      createModuleSwitches({
        settings: createSettings({ db, clock: manualClock(), logger: silentLogger() }),
        docs: db.docs,
        isBuiltin: (id) => id === 'help',
        modules: () => modules.map((id) => ({ id, summary: id, commands: [id] })),
        sync: async (g) => {
          synced.push(g);
          return syncs;
        },
      }),
  };
}

const onIn = (s: ModuleSwitches, g: GuildId): readonly string[] => s.list(g).filter((m) => m.on).map((m) => m.id);

test('the first boot keeps every module on in the servers the bot is in; a later server starts with none', () => {
  const r = rig();
  strictEqual(r.boot().seed([HOME, FRIEND], ['calc', 'tags']), true);

  const next = r.boot(['calc', 'tags', 'remind']);
  strictEqual(next.seed([HOME, FRIEND, LATER], ['calc', 'tags', 'remind']), false, 'once, ever');
  deepStrictEqual(onIn(next, HOME), ['calc', 'tags'], 'a module added later is off until somebody turns it on');
  deepStrictEqual(onIn(next, LATER), []);
});

test('a switch changes one server, survives a restart, and always re-sends that server\'s commands', async () => {
  const r = rig();
  const s = r.boot();
  s.seed([HOME, FRIEND], ['calc', 'tags']);

  const off = await s.set(HOME, 'calc', false);
  ok(off.ok);
  deepStrictEqual(off.value, { moduleId: 'calc', changed: true, synced: true });
  const again = await s.set(HOME, 'calc', false);
  ok(again.ok);
  strictEqual(again.value.changed, false);
  deepStrictEqual(r.synced, [HOME, HOME], 'repeating the command is how a failed update is retried');

  const restarted = r.boot();
  deepStrictEqual(onIn(restarted, HOME), ['tags']);
  deepStrictEqual(onIn(restarted, FRIEND), ['calc', 'tags']);
});

test('built-ins are always on, are not listed and cannot be switched', async () => {
  const s = rig().boot();
  strictEqual(s.isOn(LATER, 'help'), true);
  strictEqual(s.isOn(null, 'help'), true);
  strictEqual(s.isOn(null, 'calc'), true, 'a direct message belongs to no server, so no switch applies');
  ok(!s.list(LATER).some((m) => m.id === 'help'));
  ok(!(await s.set(LATER, 'help', false)).ok);
});

test('a module that is missing for one boot is on again when it returns', async () => {
  const r = rig();
  r.boot().seed([HOME], ['calc', 'tags']);
  const without = r.boot(['calc']);
  await without.set(HOME, 'calc', false);
  deepStrictEqual(onIn(r.boot(), HOME), ['tags']);
});

test('a list Discord refused is reported, and the switch is kept', async () => {
  const s = rig(false).boot();
  const on = await s.set(HOME, 'calc', true);
  ok(on.ok);
  deepStrictEqual(on.value, { moduleId: 'calc', changed: true, synced: false });
  strictEqual(s.isOn(HOME, 'calc'), true);
});
