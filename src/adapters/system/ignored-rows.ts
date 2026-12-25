/**
 * SAY AT BOOT WHICH STORED ROWS DO NOT COUNT: grants of an operator-only key that somebody else made,
 * and `/repo use` links whose author may not choose the repository.
 *
 * An upgrade, or a changed DISCORD_OWNER_ID, can leave either behind. Without this the first sign is
 * an approver being refused, or a server that stopped building, and both read as a bug rather than as
 * something the operator has to do again.
 */

import type { LoggerPort, ReposPort } from '#core/ports';
import { REPO_TARGET_SETTING } from '#core/ports';
import type { AccessControl } from '#adapters/system/access';
import type { SettingsStore } from '#adapters/system/settings';

export function warnIgnoredRows(input: {
  readonly access: Pick<AccessControl, 'ignoredGrants'>;
  readonly settings: Pick<SettingsStore, 'guildsWith'>;
  readonly repos: Pick<ReposPort, 'target'>;
  readonly logger: LoggerPort;
}): void {
  for (const g of input.access.ignoredGrants()) {
    input.logger.warn(
      `a grant of ${g.permKey} no longer counts: only the bot owner (DISCORD_OWNER_ID) can grant it, and only to a user. Run /access grant again in that server if they should keep it.`,
      { guildId: g.guildId, subject: `${g.subject.kind}:${g.subject.id}`, grantedBy: g.grantedBy },
    );
  }
  for (const guildId of input.settings.guildsWith(REPO_TARGET_SETTING)) {
    const target = input.repos.target(guildId);
    if (target.kind !== 'ignored') continue;
    input.logger.warn(
      'a /repo use link no longer counts, so nothing can be built from that server: only the bot owner (DISCORD_OWNER_ID), or somebody they granted repos.manage, may choose its repository. The bot owner runs /repo use there again if the link is right, or /repo clear.',
      { guildId, repoKey: target.key, linkedBy: target.linkedBy ?? 'unknown' },
    );
  }
}
