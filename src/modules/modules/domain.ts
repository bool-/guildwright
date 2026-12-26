/** `/modules`, the logic. The port owns the state; this validates the name and records who asked. */

import { Err, type Result } from '#core/result';
import { errors, type AppError } from '#core/errors';
import type { GuildId, UserId } from '#core/ids';
import { MAX_AUTOCOMPLETE_CHOICES, type AutocompleteChoice } from '#core/module';
import type { Audit, ModulesPort, ModuleSwitchOutcome, SwitchableModule } from '#core/ports';
import { toEnum, toMarkdown, type UserText } from '#core/text';

export interface SwitchInput {
  readonly guildId: GuildId;
  /** Untrusted: Discord lets a client submit a value that was never suggested. */
  readonly module: UserText;
  readonly on: boolean;
  readonly actorId: UserId;
}

export class ModulesService {
  private readonly modules: ModulesPort;
  private readonly audit: Audit;

  constructor(modules: ModulesPort, audit: Audit) {
    this.modules = modules;
    this.audit = audit;
  }

  list(guildId: GuildId): readonly SwitchableModule[] {
    return this.modules.list(guildId);
  }

  /** Only the modules the command would change: the ones that are off for `on`, and the reverse. */
  suggest(guildId: GuildId, partial: UserText, on: boolean): readonly AutocompleteChoice[] {
    const q = toMarkdown(partial, { maxLength: 100 }).text.trim().toLowerCase();
    return this.modules
      .list(guildId)
      .filter((m) => m.on !== on && [m.id, ...m.commands].some((name) => name.includes(q)))
      .slice(0, MAX_AUTOCOMPLETE_CHOICES)
      .map((m) => ({ name: m.id, value: m.id }));
  }

  async switch(input: SwitchInput): Promise<Result<ModuleSwitchOutcome, AppError>> {
    const id = toEnum(input.module, this.modules.list(input.guildId).map((m) => m.id));
    if (!id.ok) return Err(errors.notFound('module', 'Run `/modules list` to see the modules this server can switch.'));
    const done = await this.modules.set(input.guildId, id.value, input.on);
    if (done.ok && done.value.changed) {
      this.audit.record({
        action: input.on ? 'modules.on' : 'modules.off',
        actorId: input.actorId,
        guildId: input.guildId,
        detail: { module: id.value },
      });
    }
    return done;
  }
}
