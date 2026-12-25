/**
 * The half of `DISCORD_ALLOWED_GUILD_IDS` that LEAVES. The half that refuses to answer is the
 * router's, and is driven through the real `attachRouter` in `router.test.ts`.
 */

import { deepStrictEqual, match, strictEqual } from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Events, type Client } from 'discord.js';
import { fakeRecordingLogger, type FakeRecordingLogger } from '#testing/fakes';
import { attachGuildGate, NO_ALLOWED_GUILDS_WARNING, UNKNOWN_LISTED_GUILD_ERROR, servesGuild } from '#adapters/discord/guild-gate';

const HOME = '100000000000000001';
const FRIEND = '100000000000000002';
const STRANGER = '100000000000000003';
const TYPO = '100000000000000009';

interface Rig {
  readonly emitter: EventEmitter;
  readonly logger: FakeRecordingLogger;
  readonly left: readonly string[];
  readonly gate: { detach(): void };
  ready(): Promise<void>;
  join(id: string): Promise<void>;
}

/** A gateway that is already in `initial` when it becomes ready. */
function rig(allowed: readonly string[] | null, initial: readonly string[], leaveFails = false): Rig {
  const left: string[] = [];
  const cache = new Map<string, { readonly id: string; leave(): Promise<void> }>();
  const add = (id: string) => {
    const guild = {
      id,
      async leave(): Promise<void> {
        if (leaveFails) throw new Error('Authorization: Bot super-secret-token');
        left.push(id);
        cache.delete(id);
      },
    };
    cache.set(id, guild);
    return guild;
  };
  for (const id of initial) add(id);
  const emitter = new EventEmitter();
  const logger = fakeRecordingLogger();
  const gate = attachGuildGate(Object.assign(emitter, { guilds: { cache } }) as unknown as Client, { allowed, logger });
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
  return {
    emitter,
    logger,
    left,
    gate,
    ready: () => (emitter.emit(Events.ClientReady), settle()),
    join: (id) => (emitter.emit(Events.GuildCreate, add(id)), settle()),
  };
}

function said(r: Rig, text: string): number {
  return r.logger.lines.filter((l) => l.msg === text).length;
}

test('servesGuild: no list serves everyone; a list serves its members, and direct messages, which have no server', () => {
  strictEqual(servesGuild(null, STRANGER), true);
  strictEqual(servesGuild([HOME], HOME), true);
  strictEqual(servesGuild([HOME], STRANGER), false);
  strictEqual(servesGuild([HOME], null), true);
});

test('at startup the bot leaves every server that is not on the list, and only those', async () => {
  const r = rig([HOME, FRIEND], [STRANGER, HOME, FRIEND]);
  await r.ready();
  deepStrictEqual(r.left, [STRANGER]);
});

test('added to an unlisted server while running, it leaves', async () => {
  const r = rig([HOME], [HOME]);
  await r.ready();
  await r.join(STRANGER);
  deepStrictEqual(r.left, [STRANGER]);
});

test('ONE MISTYPED ID LEAVES NOTHING, even when the rest of the list is right, and the log names it', async () => {
  // DISCORD_ALLOWED_GUILD_IDS holds a typo for HOME, and DISCORD_DEV_GUILD_ID puts FRIEND on the list.
  const r = rig([TYPO, FRIEND], [HOME, FRIEND]);
  await r.ready();
  deepStrictEqual(r.left, [], 'HOME is the operator\'s own server');
  const line = r.logger.lines.find((l) => l.msg === UNKNOWN_LISTED_GUILD_ERROR);
  strictEqual(line?.level, 'error');
  deepStrictEqual(line?.fields, { notIn: TYPO, notLeaving: HOME });

  const nothingRight = rig([TYPO], [HOME, FRIEND]);
  await nothingRight.ready();
  deepStrictEqual(nothingRight.left, []);
});

test('with an id it is not in, the bot still leaves an unlisted server that adds it, and stays in the listed one once added', async () => {
  const r = rig([HOME, FRIEND], [HOME]);
  await r.ready();
  strictEqual(said(r, UNKNOWN_LISTED_GUILD_ERROR), 1);
  await r.join(STRANGER);
  await r.join(FRIEND);
  deepStrictEqual(r.left, [STRANGER]);
});

test('a leave that fails is logged without its cause\'s message, which can carry the bot token', async () => {
  const r = rig([HOME], [HOME, STRANGER], true);
  await r.ready();
  const all = JSON.stringify(r.logger.lines);
  match(all, /could not leave a server/u);
  strictEqual(all.includes('super-secret-token'), false);
});

test('NO LIST: nothing is left, one server is fine, and a second is a warning at startup or when it joins', async () => {
  const single = rig(null, [HOME]);
  await single.ready();
  strictEqual(said(single, NO_ALLOWED_GUILDS_WARNING), 0, 'a single-server operator is not nagged');
  await single.join(STRANGER);
  strictEqual(said(single, NO_ALLOWED_GUILDS_WARNING), 1);

  const several = rig(null, [HOME, STRANGER]);
  await several.ready();
  strictEqual(said(several, NO_ALLOWED_GUILDS_WARNING), 1);
  deepStrictEqual([...single.left, ...several.left], []);
});

test('detach removes both listeners', () => {
  const r = rig([HOME], [HOME]);
  r.gate.detach();
  strictEqual(r.emitter.listenerCount(Events.ClientReady) + r.emitter.listenerCount(Events.GuildCreate), 0);
});
