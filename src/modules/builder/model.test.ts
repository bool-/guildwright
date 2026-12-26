/**
 * CHOOSING A MODEL, from the command to the dispatch. The rule all of these pin: the model the card
 * names is the model that is signed and the model that runs.
 */

import { fakeEnvironmentName } from '#testing/fakes';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { errors, userMessage } from '#core/errors';
import { decodeActionRef, newApprovalId, newRequestId, toCardNonce, type RequestId } from '#core/ids';
import { BUILD_MODEL_IDS, buildModelId, type BuildModel } from '#core/models';
import { Err } from '#core/result';
import { actionsToken, renderSafeMarkdown } from '#core/text';
import type { View } from '#core/view';
import {
  GUILD,
  NOW,
  REQUESTER,
  approveSeeded,
  commandOf,
  harness,
  invocation,
  lastPost,
  payloadFor,
  requestForm,
  runtime,
  seedAwaiting,
  submission,
  type Harness,
} from '#modules/builder/harness.test';
import { chosenModel, formEntityId } from '#modules/builder/model';
import { approvalCardForRow } from '#modules/builder/cards';

function modelOn(view: View): string {
  const found = view.nodes.find((n) => n.kind === 'field' && n.name === 'Model');
  return found !== undefined && found.kind === 'field' ? renderSafeMarkdown(found.md) : '';
}

/** `/request new`, then its modal submitted, exactly as the entity segment carried it. */
async function file(h: Harness, option?: string): Promise<RequestId> {
  const opened = await commandOf(h, 'request new').handle(invocation(option === undefined ? {} : { args: { model: option } }));
  assert.equal(opened.kind, 'form');
  if (opened.kind !== 'form') throw new Error('unreachable');
  const ref = decodeActionRef(opened.form.customId);
  assert.ok(ref.ok);
  if (!ref.ok) throw new Error('unreachable');
  const out = await requestForm(h).handle(submission(undefined, REQUESTER, GUILD, ref.value.entityId));
  assert.equal(out.kind, 'view', 'filed');
  const row = h.repo.recentForRequester(GUILD, REQUESTER, 1)[0];
  assert.ok(row !== undefined);
  if (row === undefined) throw new Error('unreachable');
  return row.id;
}

/** Approve the row and run the dispatch pass; what was signed and what was sent. */
async function dispatchOf(h: Harness, id: RequestId): Promise<{ readonly signed: unknown; readonly sent: unknown }> {
  approveSeeded(h.repo, id);
  await h.build.run(payloadFor(id, h.repo.get(id)?.issueNumber ?? 1), runtime());
  assert.equal(h.dispatched.length, 1);
  return { signed: h.builds.signed.at(-1)?.['model'], sent: h.dispatched[0]?.['model'] };
}

const token = (model: BuildModel) => actionsToken.enumOf(buildModelId(model), BUILD_MODEL_IDS);

test('the model picked on /request new is on the card, signed and dispatched', async () => {
  const h = harness();
  try {
    h.builds.defaultModels.set(fakeEnvironmentName(REQUESTER), 'haiku');
    const id = await file(h, 'opus');
    assert.match(modelOn(lastPost(h)), /^Opus 5\.6/u, 'the pick beats the stored default');
    assert.deepEqual(await dispatchOf(h, id), { signed: 'claude-opus-5-6', sent: token('opus') });
  } finally {
    h.close();
  }
});

test('with nothing picked, the requester\'s own default is used', async () => {
  const h = harness();
  try {
    h.builds.defaultModels.set(fakeEnvironmentName(REQUESTER), 'haiku');
    const id = await file(h);
    assert.match(modelOn(lastPost(h)), /^Haiku 5\.5.*may fail/u);
    assert.deepEqual(await dispatchOf(h, id), { signed: 'claude-haiku-5-5', sent: token('haiku') });
  } finally {
    h.close();
  }
});

test('with nothing picked and no default, it is Sonnet 5.6', async () => {
  const h = harness();
  try {
    const id = await file(h);
    assert.equal(modelOn(lastPost(h)), 'Sonnet 5.6');
    assert.deepEqual(await dispatchOf(h, id), { signed: 'claude-sonnet-5-6', sent: token('sonnet') });
  } finally {
    h.close();
  }
});

test('changing the default after filing changes nothing about a request already on a card', async () => {
  const h = harness();
  try {
    const id = await file(h);
    h.builds.defaultModels.set(fakeEnvironmentName(REQUESTER), 'opus');
    const row = h.repo.get(id);
    const nonce = toCardNonce(row?.nonce ?? '');
    assert.ok(row !== undefined && nonce.ok);
    if (row === undefined || !nonce.ok) return;
    const redrawn = approvalCardForRow(row, nonce.value, null);
    assert.ok(redrawn !== null);
    if (redrawn !== null) assert.equal(modelOn(redrawn), 'Sonnet 5.6', 'a Sponsor click redraws the same model');
    assert.equal((await dispatchOf(h, id)).signed, 'claude-sonnet-5-6');
  } finally {
    h.close();
  }
});

test('a request filed before models could be chosen builds on the default', async () => {
  const h = harness();
  try {
    const id = seedAwaiting(h.repo, 1);
    assert.equal(h.repo.get(id)?.model, null);
    assert.equal((await dispatchOf(h, id)).signed, 'claude-sonnet-5-6');
  } finally {
    h.close();
  }
});

test('a retry keeps the model', async () => {
  const h = harness();
  try {
    const id = await file(h, 'opus');
    approveSeeded(h.repo, id);
    h.repo.finish(id, 'failed', NOW);
    const row = h.repo.get(id);
    const claimed = h.repo.reopenForDispatch({
      id,
      expectVersion: row?.version ?? 0,
      guildId: GUILD,
      repoKey: 'default',
      at: NOW,
      maxConcurrent: 5,
      maxConcurrentPerRepo: 5,
      approvalId: newApprovalId(), approverId: '555555555555555555',
    });
    assert.equal(claimed, 'claimed');
    await h.build.run(payloadFor(id, row?.issueNumber ?? 1), runtime());
    assert.equal(h.builds.signed.at(-1)?.['model'], 'claude-opus-5-6');
  } finally {
    h.close();
  }
});

test('a forged model is refused at both doors, and nothing is filed', async () => {
  const h = harness();
  try {
    const typed = await commandOf(h, 'request new').handle(invocation({ args: { model: 'claude-opus-5-6' } }));
    assert.equal(typed.kind, 'fail');

    const out = await requestForm(h).handle(submission(undefined, REQUESTER, GUILD, `${newRequestId(NOW)}.gpt`));
    assert.equal(out.kind, 'fail');
    if (out.kind === 'fail') assert.match(userMessage(out.error), /not a model/u);
    assert.equal(h.discord.posted.length, 0);
    assert.equal(h.repo.recentForRequester(GUILD, REQUESTER, 1).length, 0);
  } finally {
    h.close();
  }
});

test('a GitHub blip while reading the default stops the filing; a missing permission does not', async () => {
  const blip = harness({}, { defaultModel: async () => Err(errors.unavailable('github', 'Try again in a minute.')) });
  try {
    assert.equal((await requestForm(blip).handle(submission())).kind, 'fail', 'never guess a model they did not choose');
    assert.equal(blip.repo.recentForRequester(GUILD, REQUESTER, 1).length, 0);
  } finally {
    blip.close();
  }
  const refused = harness({}, { defaultModel: async () => Err(errors.upstream('github', 403, 'Ask an admin.', 'forbidden')) });
  try {
    await file(refused);
    assert.equal(modelOn(lastPost(refused)), 'Sonnet 5.6', 'and the card says which one it fell back to');
  } finally {
    refused.close();
  }
});

test('the choice survives the modal, and no choice reads as no choice', () => {
  const id = newRequestId(NOW);
  assert.deepEqual(chosenModel(formEntityId(id, 'opus')), { ok: true, value: 'opus' });
  assert.deepEqual(chosenModel(formEntityId(id, null)), { ok: true, value: null });
  assert.equal(chosenModel(`${id}.`).ok, false);
});
