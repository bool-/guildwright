/** `/modules`, through the shipped manifest. */

import { deepStrictEqual, match, ok, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';

import type { Args } from '#core/args';
import { createEventBus } from '#core/events';
import { newRequestId, toChannelId, toGuildId, toUserId } from '#core/ids';
import type { Invocation, Outcome } from '#core/module';
import type { ModulesPort } from '#core/ports';
import { Ok } from '#core/result';
import { renderSafeMarkdown, userTextForTest } from '#core/text';
import { validateView } from '#core/view';
import { fakeAudit, fakeLogger } from '#testing/fakes';

import modulesModule from '#modules/modules/module';
import { MAX_LIST_ROWS, present } from '#modules/modules/present';

const GUILD = toGuildId('100000000000000001');
const CHANNEL = toChannelId('300000000000000001');
const USER = toUserId('200000000000000001');
if (!GUILD.ok || !CHANNEL.ok || !USER.ok) throw new Error('fixture');
const [guildId, channelId, userId] = [GUILD.value, CHANNEL.value, USER.value];

function rig(on: Record<string, boolean>, synced = true) {
  const state = new Map(Object.entries(on));
  const port: ModulesPort = {
    list: () => [...state].map(([id, isOn]) => ({ id, summary: id, commands: [id], on: isOn })),
    isOn: (_g, id) => state.get(id) === true,
    async set(_g, moduleId, to) {
      const changed = state.get(moduleId) !== to;
      state.set(moduleId, to);
      return Ok({ moduleId, changed, synced });
    },
  };
  const audit = fakeAudit();
  const installed = modulesModule.install({ ports: { modules: port, audit }, rawConfig: {}, bus: createEventBus(() => undefined), logger: fakeLogger() });
  if (!installed.ok) throw new Error('the module must install');
  const find = (name: string) => {
    const spec = installed.value.commands.find((c) => c.name === name);
    if (spec === undefined) throw new Error(`no /${name}`);
    return spec;
  };
  const actor = { userId, roleIds: [], isAppOwner: false, memberPermissions: 0n, appPermissions: 0n };
  return {
    state,
    audit,
    run: (name: string, module = ''): Promise<Outcome> =>
      find(name).handle({
        id: newRequestId(0),
        actor,
        space: { guildId, channelId },
        args: { textRequired: () => userTextForTest(module) } as unknown as Args,
        at: 0,
      } as unknown as Invocation),
    suggest: async (name: string, partial: string) =>
      (await find(name).autocomplete?.({ actor, space: { guildId, channelId }, option: 'module', partial: userTextForTest(partial), at: 0 }))?.map((c) => c.value),
  };
}

function text(o: Outcome): string {
  if (o.kind !== 'view') return o.kind;
  return o.view.nodes.map((n) => (n.kind === 'text' ? renderSafeMarkdown(n.md) : '')).join('\n');
}

test('/modules on and off flip the switch, say so, and record who did it', async () => {
  const r = rig({ calc: true, tags: false });
  match(text(await r.run('modules on', 'tags')), /tags.* is on/u);
  match(text(await r.run('modules off', 'calc')), /calc.* is off.*data is kept/u);
  deepStrictEqual([...r.state], [['calc', false], ['tags', true]]);
  deepStrictEqual(r.audit.entries.map((e) => [e.action, e.actorId, e.guildId, e.detail]), [
    ['modules.on', userId, guildId, { module: 'tags' }],
    ['modules.off', userId, guildId, { module: 'calc' }],
  ]);

  match(text(await r.run('modules on', 'tags')), /already on/u);
  strictEqual(r.audit.entries.length, 2, 'nothing happened, so nothing is recorded');
});

test('a name that was never offered is refused', async () => {
  const r = rig({ calc: true });
  strictEqual((await r.run('modules on', 'help')).kind, 'fail');
  strictEqual(r.audit.entries.length, 0);
});

test('a list Discord refused is not reported as done', async () => {
  match(text(await rig({ tags: false }, false).run('modules on', 'tags')), /did not update.*again/u);
});

test('autocomplete offers only what the command would change', async () => {
  const r = rig({ calc: true, tags: false, remind: false });
  deepStrictEqual(await r.suggest('modules on', ''), ['tags', 'remind']);
  deepStrictEqual(await r.suggest('modules on', 'rem'), ['remind']);
  deepStrictEqual(await r.suggest('modules off', ''), ['calc']);
});

test('a server manager may switch by default, and a long list still fits on a card', () => {
  strictEqual(modulesModule.manifest.permissions['manage']?.fallback, 'guild-admin');
  strictEqual(modulesModule.manifest.permissions['manage']?.grantableBy, undefined);
  const many = Array.from({ length: MAX_LIST_ROWS + 5 }, (_, i) => ({
    id: `module-with-a-long-name-${String(i).padStart(6, '0')}`,
    summary: 's',
    commands: Array.from({ length: 9 }, (__, j) => `long-command-name ${String(j)}`),
    on: i % 2 === 0,
  }));
  const view = present.list(many);
  deepStrictEqual(validateView(view), []);
  ok(view.nodes.some((n) => n.kind === 'text' && renderSafeMarkdown(n.md).includes('5')));
});
