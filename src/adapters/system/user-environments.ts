/**
 * Whose build credential lives in which GitHub environment.
 *
 * The name is RANDOM, not derived from the Discord id. Environment names are listed to anybody who
 * can read the repository and printed in every build log, and a hash of an id would not hide it:
 * ids are guessable enough to try them all. `core_user_environments` is the only link.
 *
 * ONE NAME PER PERSON, the same in every configured repository, so `/credentials` and the builder
 * agree on it without asking each other.
 */

import { randomBytes } from 'node:crypto';
import type { UserId } from '#core/ids';
import { USER_ENVIRONMENT_PREFIX, toEnvironmentName, type ClockPort, type DbPort, type EnvironmentName } from '#core/ports';
import { sql } from '#core/sql';
import { CORE_TABLES } from '#adapters/system/schema';
import { textCol, type Row } from '#adapters/system/rows';

export interface UserEnvironments {
  /** This person's environment name, minted and stored the first time it is asked for. */
  nameFor(userId: UserId): EnvironmentName;
}

export function createUserEnvironments(deps: {
  /** Must be a CORE-scoped port (`tablePrefix === 'core_'`). */
  readonly db: DbPort;
  readonly clock: ClockPort;
}): UserEnvironments {
  const { db, clock } = deps;
  const table = db.table(CORE_TABLES.userEnvironments);

  const read = (userId: UserId): string | null => {
    const row = db.query<Row>(sql`SELECT name FROM ${table} WHERE user_id = ${userId}`)[0];
    return row === undefined ? null : textCol(row, 'name');
  };

  return {
    nameFor(userId) {
      let name = read(userId);
      if (name === null) {
        name = `${USER_ENVIRONMENT_PREFIX}${randomBytes(16).toString('hex')}`;
        db.execute(sql`INSERT INTO ${table} (user_id, name, created_at_ms) VALUES (${userId}, ${name}, ${clock.now()})`);
      }
      // THROWS on a row this file could not have written. Minting a replacement would strand the
      // credential, and falling back to the shared environment would move the bill.
      const parsed = toEnvironmentName(name);
      if (!parsed.ok) throw new Error('core_user_environments holds a name the bot could not have made');
      return parsed.value;
    },
  };
}
