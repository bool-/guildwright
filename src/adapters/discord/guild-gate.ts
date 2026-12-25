/**
 * WHICH SERVERS THIS BOT SERVES AT ALL: `DISCORD_ALLOWED_GUILD_IDS`.
 *
 * WHAT IT CLOSES. "Public Bot" is a switch in Discord's portal, outside this process, and turning
 * it off does not remove the bot from a server it is already in. Whoever manages such a server
 * holds every permission whose default is a server manager. With a list, a server the operator did
 * not name gets no answer to anything, and the bot leaves it.
 *
 * TWO HALVES, because neither covers the other:
 *
 *  - `servesGuild` is asked by the router before anything else runs. An interaction can come from a
 *    server the bot is NOT a member of (it can be installed with only the `applications.commands`
 *    scope), where there is nothing to leave, and one can arrive while a leave is still in flight.
 *  - `attachGuildGate` leaves: every unlisted server at startup, and a new one as it joins.
 *
 * WITH NO LIST every server is served, as before the setting existed, and being in more than one
 * is logged as a warning.
 */

import { Events, type Client, type Guild } from 'discord.js';
import type { LoggerPort } from '#core/ports';

/** `null` is "no list was set". A direct message has no server, so no list can refuse it. */
export function servesGuild(allowed: readonly string[] | null, guildId: string | null): boolean {
  return allowed === null || guildId === null || allowed.includes(guildId);
}

export const NO_ALLOWED_GUILDS_WARNING =
  'THIS BOT IS IN MORE THAN ONE SERVER AND DISCORD_ALLOWED_GUILD_IDS IS NOT SET, so it answers in every server that adds it. Set DISCORD_ALLOWED_GUILD_IDS to the ids of the servers you mean to serve and restart; the bot leaves the others.';

export const NO_LISTED_GUILD_ERROR =
  'DISCORD_ALLOWED_GUILD_IDS names none of the servers this bot is in, which is more likely a wrong id than a decision to leave them all. It is staying in them and answering in none. Correct the list and restart.';

export interface GuildGateIO {
  /** `cfg.discord.allowedGuildIds`. */
  readonly allowed: readonly string[] | null;
  readonly logger: LoggerPort;
}

export function attachGuildGate(client: Client, io: GuildGateIO): { detach(): void } {
  const log = io.logger.child({ component: 'guild-gate' });

  async function leave(guild: Guild): Promise<void> {
    try {
      await guild.leave();
      log.warn('left a server that is not in DISCORD_ALLOWED_GUILD_IDS', { guildId: guild.id });
    } catch (cause: unknown) {
      // Not fatal: the router refuses the server whether or not the bot is still in it. Only the
      // error's name is logged, because a REST error carries the request and so the bot token.
      log.error('could not leave a server that is not in DISCORD_ALLOWED_GUILD_IDS; ignoring it instead', {
        guildId: guild.id,
        cause: cause instanceof Error ? cause.name : 'unknown',
      });
    }
  }

  function warnIfOpen(): void {
    const ids = [...client.guilds.cache.keys()];
    if (io.allowed === null && ids.length > 1) log.warn(NO_ALLOWED_GUILDS_WARNING, { guilds: ids.length, guildIds: ids.join(',') });
  }

  const onReady = (): void => {
    warnIfOpen();
    const guilds = [...client.guilds.cache.values()];
    const unlisted = guilds.filter((g) => !servesGuild(io.allowed, g.id));
    if (unlisted.length === 0) return;
    if (unlisted.length === guilds.length) {
      // Leaving cannot be undone from here: somebody who manages each server has to invite the
      // bot again. One mistyped id must not cost the operator their own server.
      log.error(NO_LISTED_GUILD_ERROR, { guildIds: guilds.map((g) => g.id).join(',') });
      return;
    }
    for (const g of unlisted) void leave(g);
  };

  const onJoin = (guild: Guild): void => {
    if (servesGuild(io.allowed, guild.id)) warnIfOpen();
    else void leave(guild);
  };

  client.on(Events.ClientReady, onReady);
  client.on(Events.GuildCreate, onJoin);
  return {
    detach(): void {
      client.off(Events.ClientReady, onReady);
      client.off(Events.GuildCreate, onJoin);
    },
  };
}
