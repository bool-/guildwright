/** `/modules`, the commands and their views. */

import type { AutocompleteRequest, CommandOption, CommandSpec } from '#core/module';
import type { ModuleSwitchOutcome, SwitchableModule } from '#core/ports';
import type { PermissionRef } from '#core/policy';
import { limit } from '#core/ratelimit';
import { md, mdInlineCode } from '#core/text';
import type { View, ViewNode } from '#core/view';
import type { ModulesService } from '#modules/modules/domain';

/** The table becomes one embed description, which Discord caps at 4096 characters. */
export const MAX_LIST_ROWS = 30;
const COMMANDS_MAX = 60;

/** `/tag get, /tag set`, clipped so that one module cannot use up the card. */
function commandList(names: readonly string[]): string {
  const all = names.map((n) => `/${n}`).join(', ');
  return all.length <= COMMANDS_MAX ? all : `${all.slice(0, COMMANDS_MAX - 1)}…`;
}

export const present = {
  list(modules: readonly SwitchableModule[]): View {
    if (modules.length === 0) {
      return {
        accent: 'info',
        ephemeral: true,
        nodes: [{ kind: 'text', md: md`This bot has only its built-in commands, which are always on.` }],
      };
    }
    const shown = modules.slice(0, MAX_LIST_ROWS);
    const nodes: ViewNode[] = [
      { kind: 'heading', text: 'Modules in this server', icon: 'info' },
      { kind: 'table', head: ['module', 'here', 'commands'], rows: shown.map((m) => [m.id, m.on ? 'on' : 'off', commandList(m.commands)]) },
    ];
    if (modules.length > shown.length) {
      nodes.push({ kind: 'text', md: md`...and ${mdInlineCode(String(modules.length - shown.length))} more. ${mdInlineCode('/modules on')} suggests every module that is off.` });
    }
    nodes.push({ kind: 'text', md: md`Use ${mdInlineCode('/modules on')} and ${mdInlineCode('/modules off')} to change this server's list.` });
    return { accent: 'info', ephemeral: true, nodes };
  },

  switched(done: ModuleSwitchOutcome, on: boolean): View {
    const id = mdInlineCode(done.moduleId);
    const state = on ? md`on` : md`off`;
    if (!done.synced) {
      return {
        accent: 'warn',
        ephemeral: true,
        nodes: [{ kind: 'text', md: md`${id} is ${state} here, but Discord did not update this server's command list. Run the same command again in a few minutes.` }],
      };
    }
    if (!done.changed) {
      return { accent: 'info', ephemeral: true, nodes: [{ kind: 'text', md: md`Nothing changed: ${id} was already ${state} here.` }] };
    }
    return {
      accent: 'ok',
      ephemeral: true,
      nodes: [
        {
          kind: 'text',
          md: on
            ? md`${id} is on. Its commands are in this server now.`
            : md`${id} is off. Its commands are gone from this server, and its data is kept. Anything it had already scheduled still runs.`,
        },
      ],
    };
  },
};

const MODULE_OPTION: CommandOption = {
  name: 'module',
  description: 'Module name, as /modules list shows it',
  type: 'text',
  required: true,
  autocomplete: true,
  minLength: 1,
  maxLength: 31,
};

export function modulesCommands(svc: ModulesService, perms: Readonly<Record<'manage', PermissionRef>>): readonly CommandSpec[] {
  const flip = (on: boolean): CommandSpec => ({
    name: on ? 'modules on' : 'modules off',
    description: on ? 'Turn a module on in this server' : 'Turn a module off in this server',
    surface: 'guild',
    options: [MODULE_OPTION],
    permission: perms.manage,
    // Discord allows 200 new commands per server per day, and turning a module on creates its commands.
    limit: [limit.perUser(20, 3_600_000), limit.perGuild(60, 86_400_000)],
    needs: [],
    ack: 'defer-ephemeral',
    async handle(inv) {
      const guildId = inv.space.guildId;
      if (guildId === null) return { kind: 'silent' };
      const done = await svc.switch({ guildId, module: inv.args.textRequired('module'), on, actorId: inv.actor.userId });
      return done.ok ? { kind: 'view', view: present.switched(done.value, on) } : { kind: 'fail', error: done.error };
    },
    async autocomplete(req: AutocompleteRequest) {
      return req.space.guildId === null ? [] : svc.suggest(req.space.guildId, req.partial, on);
    },
  });

  return [
    {
      name: 'modules list',
      description: 'Show which modules are on in this server',
      surface: 'guild',
      options: [],
      permission: perms.manage,
      limit: [limit.perUser(10, 60_000)],
      needs: [],
      ack: 'defer-ephemeral',
      async handle(inv) {
        const guildId = inv.space.guildId;
        if (guildId === null) return { kind: 'silent' };
        return { kind: 'view', view: present.list(svc.list(guildId)) };
      },
    },
    flip(true),
    flip(false),
  ];
}
