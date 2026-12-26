/**
 * EACH SERVER'S OWN COMMAND LIST: the modules that are on there (`ModulesPort`).
 *
 * The built-ins are registered globally and are not in it, except in `DISCORD_DEV_GUILD_ID`, which
 * gets both. Discord replaces a whole list at a time and applies a server's list at once.
 *
 * DIRECT MESSAGES BELONG TO NO SERVER, and Discord does not offer a server's commands there. So a
 * module's command that works in one is ALSO registered globally, for direct messages only
 * (`globalCommands`). Discord allows the same name in both places, and shows the global one in no
 * server. No server's switch applies to it.
 *
 * ONE SYNC AT A TIME PER SERVER, each reading the switches when its turn comes. Two at once could
 * land in the wrong order and leave Discord with the older list.
 */

import { Events, type Client, type Guild } from 'discord.js';
import { operatorMessage } from '#core/errors';
import { toGuildId, type GuildId } from '#core/ids';
import type { LoggerPort } from '#core/ports';
import { deployCommands, type CommandDeployIO, type DeployableCommand } from '#adapters/discord/client';

/** The global list: the built-ins, and a direct-message copy of each module command that works in one. */
export function globalCommands(builtins: readonly DeployableCommand[], modules: readonly DeployableCommand[]): readonly DeployableCommand[] {
  return [...builtins, ...modules.filter((c) => c.surface !== 'guild').map((c): DeployableCommand => ({
    name: c.name,
    description: c.description,
    options: c.options,
    surface: 'dm',
  }))];
}

export interface GuildCommandsIO extends Omit<CommandDeployIO, 'guildId'> {
  /** What this server's list should hold right now. */
  commandsFor(guildId: GuildId): readonly DeployableCommand[];
}

export interface GuildCommands {
  /** True when Discord has the list. `force` sends it even if it matches the last one sent. */
  sync(guildId: GuildId, force?: boolean): Promise<boolean>;
}

export function createGuildCommands(io: GuildCommandsIO): GuildCommands {
  const last = new Map<GuildId, Promise<boolean>>();

  async function deploy(guildId: GuildId, force: boolean): Promise<boolean> {
    const store = force ? { read: () => undefined, write: io.store.write } : io.store;
    const done = await deployCommands({ ...io, store, guildId }, io.commandsFor(guildId).filter((c) => c.surface !== 'dm'));
    if (!done.ok) io.logger.error('could not update a server\'s command list', { guildId, cause: operatorMessage(done.error) });
    return done.ok;
  }

  return {
    sync(guildId, force = false) {
      const next = (last.get(guildId) ?? Promise.resolve(true)).then(() => deploy(guildId, force));
      // The queue goes on after a throw; the caller of this sync still sees it.
      last.set(guildId, next.catch(() => false));
      return next;
    },
  };
}

export interface GuildCommandsGatewayIO {
  readonly serves: (guildId: string) => boolean;
  /** Runs once the bot knows its servers, before any list is sent. */
  readonly onReady: (guildIds: readonly GuildId[]) => void;
  readonly commands: GuildCommands;
  readonly logger: LoggerPort;
}

/** Sync every server at startup, and each new one as it joins. */
export function attachGuildCommands(client: Client, io: GuildCommandsGatewayIO): { detach(): void } {
  async function syncAll(guildIds: readonly GuildId[], force: boolean): Promise<void> {
    for (const guildId of guildIds) {
      try {
        await io.commands.sync(guildId, force);
      } catch (cause: unknown) {
        io.logger.error('a server\'s command list sync threw', { guildId, cause: cause instanceof Error ? cause.name : 'unknown' });
      }
    }
  }

  const served = (ids: Iterable<string>): readonly GuildId[] =>
    [...ids].flatMap((raw) => {
      const id = toGuildId(raw);
      return id.ok && io.serves(raw) ? [id.value] : [];
    });

  const onReady = (): void => {
    const ids = served(client.guilds.cache.keys());
    io.onReady(ids);
    void syncAll(ids, false);
  };
  // Forced: the bot may have been here before, and Discord may have dropped the list when it left.
  const onJoin = (guild: Guild): void => void syncAll(served([guild.id]), true);

  client.on(Events.ClientReady, onReady);
  client.on(Events.GuildCreate, onJoin);
  return {
    detach(): void {
      client.off(Events.ClientReady, onReady);
      client.off(Events.GuildCreate, onJoin);
    },
  };
}
