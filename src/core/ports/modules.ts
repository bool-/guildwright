/**
 * WHICH MODULES ARE ON IN WHICH SERVER, as a port.
 *
 * One process loads every module once; this decides where each is offered. It is a switch, NOT a
 * boundary: a module that is off here still runs in the same process, with the same ports. Durable
 * jobs and event subscribers are not gated, so a reminder set before the switch still arrives.
 *
 * The engine's built-ins are always on and are never listed. Without `/modules` itself, a server
 * could turn off its only way back.
 */

import type { AppError } from '#core/errors';
import type { GuildId } from '#core/ids';
import type { Result } from '#core/result';

/** One module a server can switch, as it stands in that server. */
export interface SwitchableModule {
  readonly id: string;
  readonly summary: string;
  /** Full command names, e.g. `tag get`. */
  readonly commands: readonly string[];
  readonly on: boolean;
}

export interface ModuleSwitchOutcome {
  readonly moduleId: string;
  /** False when it was already in the state asked for. */
  readonly changed: boolean;
  /** False when Discord did not take the server's new command list. The switch is saved anyway. */
  readonly synced: boolean;
}

export interface ModulesPort {
  /** Every module a server can switch, by id. */
  list(guildId: GuildId): readonly SwitchableModule[];
  /** Always true for a built-in, and in a direct message (`null`), which no server's switch covers. */
  isOn(guildId: GuildId | null, moduleId: string): boolean;
  /** Save the switch, then send Discord the server's command list - also when nothing changed. */
  set(guildId: GuildId, moduleId: string, on: boolean): Promise<Result<ModuleSwitchOutcome, AppError>>;
}
