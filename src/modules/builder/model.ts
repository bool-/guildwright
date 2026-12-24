/**
 * WHICH MODEL BUILDS A REQUEST: the option on `/request new`, how the choice survives the modal,
 * and the requester's stored default. The list itself is `#core/models`.
 */

import type { CommandOption } from '#core/module';
import { Err, Ok, type Result } from '#core/result';
import { errors, type AppError } from '#core/errors';
import type { RequestId } from '#core/ids';
import { buildEnvironmentName } from '#core/text';
import { BUILD_MODELS, DEFAULT_BUILD_MODEL, parseBuildModel, type BuildModel } from '#core/models';
import type { BuildsPort, LoggerPort } from '#core/ports';

export const MODEL_OPTION: CommandOption = {
  name: 'model',
  // Discord caps this at 100 characters.
  description: 'Which Claude model builds it. Opus costs more; haiku is cheap but may fail',
  type: 'text',
  required: false,
  choices: BUILD_MODELS,
};

const SEPARATOR = '.';

/**
 * The entity segment of the modal's `custom_id`: the request id, plus the model when one was picked
 * on the command. A slash command's options are gone by the time its modal is submitted, and this
 * segment is what comes back.
 */
export function formEntityId(id: RequestId, model: BuildModel | null): string {
  return model === null ? id : `${id}${SEPARATOR}${model}`;
}

/**
 * The model carried by `formEntityId`; `null` when none was picked. It round-tripped through the
 * client, so it is checked against the list again and an unknown one is refused, not defaulted.
 */
export function chosenModel(entityId: string): Result<BuildModel | null, AppError> {
  const at = entityId.indexOf(SEPARATOR);
  if (at < 0) return Ok(null);
  const model = parseBuildModel(entityId.slice(at + 1));
  return model === null
    ? Err(errors.validation('model', 'That is not a model this bot builds with.', `Run /request new again and pick one of: ${BUILD_MODELS.join(', ')}.`))
    : Ok(model);
}

/**
 * The requester's own default, set with `/credentials model`, or the bot's.
 *
 * A GitHub blip is an error the requester can retry: guessing would file a request on a model they
 * did not choose. A refusal that retrying cannot fix (a token without the Environments permission,
 * on an install where the server pays) falls back to the default instead of stopping every
 * request, and the approval card names the model either way.
 */
export async function defaultModelOf(
  builds: Pick<BuildsPort, 'defaultModel'>,
  logger: LoggerPort,
  userId: string,
): Promise<Result<BuildModel, AppError>> {
  const stored = await builds.defaultModel(buildEnvironmentName(userId));
  if (stored.ok) return Ok(stored.value ?? DEFAULT_BUILD_MODEL);
  if (stored.error.retryable) return stored;
  logger.warn('cannot read default models; requests that name none build on the default', { code: stored.error.code });
  return Ok(DEFAULT_BUILD_MODEL);
}
