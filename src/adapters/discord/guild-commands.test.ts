/** What Discord is sent for each server, and when. */

import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Events, InteractionContextType, type Client } from 'discord.js';
import { toGuildId, type GuildId } from '#core/ids';
import { buildCommandPayloads, memoryCommandSyncStore, type DeployableCommand } from '#adapters/discord/client';
import { attachGuildCommands, createGuildCommands, globalCommands } from '#adapters/discord/guild-commands';
import { fakeRecordingLogger } from '#testing/fakes';

function guild(raw: string): GuildId {
  const r = toGuildId(raw);
  if (!r.ok) throw new Error('fixture');
  return r.value;
}
const HOME = guild('100000000000000001');
const FRIEND = guild('100000000000000002');
const STRANGER = guild('100000000000000003');

const command = (name: string): DeployableCommand => ({ name, description: name, surface: 'both', options: [] });

function rig() {
  const on = new Map<GuildId, string[]>();
  const sent: { route: string; names: string[]; body: readonly Record<string, unknown>[] }[] = [];
  const control = { fail: false, gate: Promise.resolve() };
  const logger = fakeRecordingLogger();
  const commands = createGuildCommands({
    async put(route, body) {
      const list = body as readonly Record<string, unknown>[];
      await control.gate;
      if (control.fail) throw Object.assign(new Error('Missing Access'), { status: 403 });
      sent.push({ route, names: list.map((c) => String(c['name'])), body: list });
    },
    clientId: '42',
    store: memoryCommandSyncStore(),
    logger,
    commandsFor: (g) => (on.get(g) ?? []).map(command),
  });
  return { on, sent, control, logger, commands };
}

test('each server is sent its own list, and an unchanged one is not sent again unless forced', async () => {
  const r = rig();
  r.on.set(HOME, ['calc', 'tag']);
  strictEqual(await r.commands.sync(HOME), true);
  strictEqual(await r.commands.sync(FRIEND), true);
  strictEqual(await r.commands.sync(HOME), true);
  deepStrictEqual(r.sent.map((s) => [s.route, s.names]), [
    [`/applications/42/guilds/${HOME}/commands`, ['calc', 'tag']],
    [`/applications/42/guilds/${FRIEND}/commands`, []],
  ]);
  ok(!('contexts' in (r.sent[0]?.body[0] ?? {})), 'a global-only field');

  await r.commands.sync(HOME, true);
  strictEqual(r.sent.length, 3);
});

test('two switches in quick succession end with Discord holding the newer list', async () => {
  const r = rig();
  let open = (): void => undefined;
  r.control.gate = new Promise((resolve) => {
    open = resolve;
  });
  r.on.set(HOME, ['calc']);
  const first = r.commands.sync(HOME);
  await new Promise((resolve) => setImmediate(resolve));
  r.on.set(HOME, ['calc', 'tag']);
  const second = r.commands.sync(HOME);
  await new Promise((resolve) => setImmediate(resolve));
  open();
  deepStrictEqual(await Promise.all([first, second]), [true, true]);
  deepStrictEqual(r.sent.map((s) => s.names), [['calc'], ['calc', 'tag']]);
});

test('a refused list is reported and retried, not remembered as sent', async () => {
  const r = rig();
  r.on.set(HOME, ['calc']);
  r.control.fail = true;
  strictEqual(await r.commands.sync(HOME), false);
  strictEqual(r.logger.lines.filter((l) => l.level === 'error').length, 1);
  r.control.fail = false;
  strictEqual(await r.commands.sync(HOME), true);
  strictEqual(r.sent.length, 1);
});

test('at startup every served server is synced after onReady; a new one is synced as it joins', async () => {
  const r = rig();
  const emitter = new EventEmitter();
  const cache = new Map([HOME, STRANGER].map((id) => [id, { id }]));
  const attached = attachGuildCommands(Object.assign(emitter, { guilds: { cache } }) as unknown as Client, {
    serves: (id) => id !== STRANGER,
    // As the seed does: the switches must be written before the first list is built from them.
    onReady: (ids) => ids.forEach((id) => r.on.set(id, ['calc'])),
    commands: r.commands,
    logger: r.logger,
  });
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

  emitter.emit(Events.ClientReady);
  await settle();
  deepStrictEqual(r.sent.map((s) => [s.route.includes(HOME), s.names]), [[true, ['calc']]]);

  emitter.emit(Events.GuildCreate, { id: FRIEND });
  emitter.emit(Events.GuildCreate, { id: STRANGER });
  await settle();
  deepStrictEqual(r.sent.slice(1).map((s) => [s.route.includes(FRIEND), s.names]), [[true, []]]);

  attached.detach();
  strictEqual(emitter.listenerCount(Events.ClientReady) + emitter.listenerCount(Events.GuildCreate), 0);
});

test('a module command is global for direct messages only, and one that needs a server is not global at all', () => {
  const built = buildCommandPayloads(
    globalCommands([command('ping')], [command('calc'), { ...command('tag'), surface: 'guild' }]),
  );
  ok(built.ok);
  deepStrictEqual(built.value.map((c) => [c.name, c.contexts]), [
    ['ping', [InteractionContextType.Guild, InteractionContextType.BotDM]],
    ['calc', [InteractionContextType.BotDM]],
  ]);
});
