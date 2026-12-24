/**
 * THE MODELS A BUILD MAY RUN ON: the one list in the bot.
 *
 * A requester picks a FAMILY (`sonnet`), and that is what a row, a stored default and a card
 * carry. The full model id is looked up here at dispatch, so moving a family to a new version is
 * one line in this table and does not strand a request filed the day before.
 *
 * WHY IT IS A CLOSED LIST AND NOT A SETTING: the id becomes `--model` on a command line in a job
 * that holds somebody's credentials, and it decides what that person is charged. So free text never
 * gets near it: the bot offers only these, the approval signs the chosen id, and the workflow checks
 * it again against its own copy of the list. `contract.test.ts` fails when the two lists differ.
 */

/** What a person can pick, in the order it is offered. */
export const BUILD_MODELS = ['sonnet', 'opus', 'haiku'] as const;

export type BuildModel = (typeof BUILD_MODELS)[number];

/** What a build runs on when nobody chose. */
export const DEFAULT_BUILD_MODEL: BuildModel = 'sonnet';

interface ModelEntry {
  /** The exact id sent as the workflow's `model` input. No dots: the approval tuple is dot-joined. */
  readonly id: string;
  /** What a card calls it. */
  readonly label: string;
}

const TABLE: Readonly<Record<BuildModel, ModelEntry>> = {
  sonnet: { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
  opus: { id: 'claude-opus-5-6', label: 'Opus 5.6 (costs about twice as much as Sonnet)' },
  haiku: { id: 'claude-haiku-5-5', label: 'Haiku 5.5 (cheap, may fail)' },
};

/** Every id the bot can dispatch. The workflow must accept exactly these. */
export const BUILD_MODEL_IDS: readonly string[] = BUILD_MODELS.map((m) => TABLE[m].id);

export function buildModelId(model: BuildModel): string {
  return TABLE[model].id;
}

export function buildModelLabel(model: BuildModel): string {
  return TABLE[model].label;
}

/** Read a family back from somewhere it was a plain string. `null` when it is not one of ours. */
export function parseBuildModel(value: string): BuildModel | null {
  return BUILD_MODELS.find((m) => m === value) ?? null;
}

/**
 * The model a stored row builds with. Null is a request filed before models could be chosen, and an
 * unknown name is one whose family has since been removed; both build on the default.
 */
export function storedBuildModel(value: string | null): BuildModel {
  return (value === null ? null : parseBuildModel(value)) ?? DEFAULT_BUILD_MODEL;
}
