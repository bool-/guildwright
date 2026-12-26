/**
 * `/modules`: which modules are on in this server.
 *
 * `modules` is the only port that can change anything, and it can only flip a switch: it cannot load
 * code, and it cannot turn off a built-in.
 */

import { z } from 'zod';
import { defineModule } from '#core/module';
import type { SwitchableModule } from '#core/ports';
import { ModulesService } from '#modules/modules/domain';
import { modulesCommands, present } from '#modules/modules/present';

const SAMPLE: readonly SwitchableModule[] = [
  { id: 'calc', summary: 'Quick math.', commands: ['calc'], on: true },
  { id: 'tags', summary: 'Save and recall canned responses.', commands: ['tag get', 'tag set'], on: false },
];

export default defineModule({
  id: 'modules', // MUST equal the folder name
  summary: 'Choose which modules are on in this server.',
  capabilities: ['modules', 'audit'],
  config: z.object({}),
  permissions: {
    // A server's own managers: a switch reaches no further than the server it is used in.
    manage: { summary: 'Turn modules on and off in this server', fallback: 'guild-admin' },
  },
  publishes: {},
  migrations: false,

  setup(ctx) {
    const svc = new ModulesService(ctx.ports.modules, ctx.ports.audit);
    return {
      commands: modulesCommands(svc, ctx.perms),
      previews: {
        list: present.list(SAMPLE),
        empty: present.list([]),
        on: present.switched({ moduleId: 'tags', changed: true, synced: true }, true),
        off: present.switched({ moduleId: 'tags', changed: true, synced: true }, false),
        unchanged: present.switched({ moduleId: 'tags', changed: false, synced: true }, true),
        unsynced: present.switched({ moduleId: 'tags', changed: true, synced: false }, true),
      },
      async health() {
        return { status: 'ok', detail: 'per-server switches ready' };
      },
    };
  },
});
