/**
 * The per-server module switches, over `core_settings` (`ModulesPort`).
 *
 * A server's row lists the modules that are ON. NO ROW MEANS NONE, so a server that joins later, and
 * a module added later, both start off until somebody who manages the server says otherwise.
 *
 * THE ONE EXCEPTION IS `seed`. Before this existed every module worked in every server. The first
 * boot that has it turns everything loaded on in every server the bot is already in, once, so an
 * upgrade takes nothing away.
 *
 * An id no loaded module has is kept in the row: a quarantined module comes back on when it is fixed.
 */

import { errors } from '#core/errors';
import type { GuildId } from '#core/ids';
import type { DbPort, ModulesPort, SettingsPort, SwitchableModule } from '#core/ports';
import { Err, Ok } from '#core/result';

export const MODULES_ON_SETTING = 'modules.on';

const SEED_COLLECTION = 'module_switches';
const SEED_ID = 'seeded';

export interface ModuleSwitches extends ModulesPort {
  /** Turn `moduleIds` on in each server without a row. Does nothing after the first call, ever. */
  seed(guildIds: readonly GuildId[], moduleIds: readonly string[]): boolean;
}

export interface ModuleSwitchesDeps {
  readonly settings: SettingsPort;
  /** Must be a CORE-scoped port. Remembers that `seed` has run. */
  readonly docs: DbPort['docs'];
  readonly isBuiltin: (moduleId: string) => boolean;
  /** The loaded modules that are not built-ins. Late-bound: ports are wired before install. */
  readonly modules: () => readonly Omit<SwitchableModule, 'on'>[];
  /** Send Discord this server's command list. True when Discord has it. */
  readonly sync: (guildId: GuildId) => Promise<boolean>;
}

export function createModuleSwitches(deps: ModuleSwitchesDeps): ModuleSwitches {
  const { settings, docs, isBuiltin, modules, sync } = deps;

  function onIn(guildId: GuildId): readonly string[] {
    const ids = settings.get(guildId, MODULES_ON_SETTING)?.['ids'];
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  }

  function write(guildId: GuildId, ids: Iterable<string>): void {
    settings.set(guildId, MODULES_ON_SETTING, { ids: [...new Set(ids)].sort() });
  }

  return {
    list(guildId) {
      const on = onIn(guildId);
      return modules()
        .map((m) => ({ ...m, on: on.includes(m.id) }))
        .sort((a, b) => a.id.localeCompare(b.id));
    },

    isOn(guildId, moduleId) {
      return isBuiltin(moduleId) || (guildId !== null && onIn(guildId).includes(moduleId));
    },

    async set(guildId, moduleId, on) {
      if (!modules().some((m) => m.id === moduleId)) {
        return Err(errors.notFound('module', 'Run `/modules list` to see the modules this server can switch.'));
      }
      const before = onIn(guildId);
      const changed = before.includes(moduleId) !== on;
      if (changed) write(guildId, on ? [...before, moduleId] : before.filter((id) => id !== moduleId));
      return Ok({ moduleId, changed, synced: await sync(guildId) });
    },

    seed(guildIds, moduleIds) {
      if (docs.get(SEED_COLLECTION, SEED_ID) !== undefined) return false;
      for (const guildId of guildIds) {
        if (settings.get(guildId, MODULES_ON_SETTING) === undefined) write(guildId, moduleIds);
      }
      docs.put(SEED_COLLECTION, SEED_ID, { guilds: guildIds.length }, 0);
      return true;
    },
  };
}
