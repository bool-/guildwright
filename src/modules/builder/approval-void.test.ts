/**
 * GIVING UP ON AN APPROVAL WITHOUT PAYING TWICE.
 *
 * The dispatch pass ends an approval when the approver, the server or the server's repository link
 * no longer allows it. These tests pin what that must not do: abandon a build the approval already
 * started, touch a request that is back on its card, use up the requester's retries, or say it is
 * done when nothing was put back.
 */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { errors } from '#core/errors';
import { newCardNonce, newRequestId, toCardNonce, type RequestId } from '#core/ids';
import type { ClickInvocation, Outcome } from '#core/module';
import { actionsToken } from '#core/text';
import type { BuilderGuildAccess } from '#core/ports/repos';
import { Err, Ok } from '#core/result';
import { fakeRepoSet } from '#testing/fakes';
import {
  APPROVER,
  CHANNEL,
  GUILD,
  NOW,
  REQUESTER,
  RUN_URL,
  SEED_SLOTS,
  SURFACE,
  approveSeeded,
  channelId,
  commandOf,
  fieldNames,
  guildId,
  harness,
  headings,
  invocation,
  okStatus,
  payloadFor,
  progress,
  runtime,
  seedAwaiting,
  seedDispatching,
  seedRunning,
  textOf,
  url,
  userId,
  type BuildsOverrides,
  type Harness,
} from '#modules/builder/harness.test';
import { surfaceOf } from '#modules/builder/cards';
import { buildDedupeKey } from '#modules/builder/module';

const MINUTE = 60_000;

/** A dispatch GitHub accepted without saying which run it made, and the run list as a test sets it. */
function blindGithub() {
  const state = { listed: false, fail: false, searched: [] as { name: unknown; since: number }[] };
  const overrides: BuildsOverrides = {
    dispatch: async (req) => Ok({ kind: 'blind', correlateBy: req.runName }),
    async findRunByName(name, since) {
      state.searched.push({ name, since });
      if (state.fail) return Err(errors.unavailable('github', 'Try again.'));
      return Ok(state.listed ? { runId: 9, runUrl: url(RUN_URL) } : null);
    },
    runStatus: () => okStatus('in-progress', RUN_URL),
  };
  return { state, overrides };
}

function approve(h: Harness, id: RequestId): Promise<Outcome> {
  const nonce = toCardNonce(h.repo.get(id)?.nonce ?? '');
  const click: ClickInvocation = {
    id: newRequestId(NOW),
    actor: { userId: userId(APPROVER), roleIds: [], isAppOwner: false, memberPermissions: 0n, appPermissions: 0n },
    space: { guildId: guildId(GUILD), channelId: channelId(CHANNEL) },
    ref: { moduleId: 'builder', action: 'approve', entityId: id, nonce: nonce.ok ? nonce.value : newCardNonce() },
    surface: SURFACE,
    progress: progress(),
    at: NOW,
  };
  const action = h.installed.actions.find((a) => a.name === 'approve');
  assert.ok(action !== undefined);
  if (action === undefined) throw new Error('unreachable');
  return Promise.resolve(action.handle(click));
}

const voids = (h: Harness): number => h.audit.entries.filter((e) => e.action === 'builder.approval_void').length;

// ---------------------------------------------------------------------------------------
// A build that may already be running
// ---------------------------------------------------------------------------------------

/** The three reasons an approval is given up on, each switched on after the first dispatch. */
const REASONS = ['approver', 'server', 'link'] as const;

for (const reason of REASONS) {
  test(`A BUILD ALREADY STARTED IS FOLLOWED, not paid for twice, when its run was never found and the ${reason} stops counting`, async () => {
    const github = blindGithub();
    let given: BuilderGuildAccess = { allowed: true, via: 'configured' };
    let ignored = false;
    const h = harness({}, github.overrides, {}, null, () => (ignored ? { key: 'default', linkedBy: REQUESTER } : null), () => given);
    try {
      const id = seedDispatching(h.repo, 42);
      const approvalId = h.repo.get(id)?.approvalId ?? '';
      await h.build.run(payloadFor(id, 42), runtime());
      assert.equal(h.repo.get(id)?.dispatchAttempts, 1, 'dispatched blind');
      assert.equal(h.repo.get(id)?.runId, null, 'and no run found yet');

      if (reason === 'approver') h.setApprover(false);
      if (reason === 'server') given = { allowed: false };
      if (reason === 'link') ignored = true;

      // GitHub cannot say: wait, do not decide.
      github.state.fail = true;
      h.setNow(NOW + 10 * MINUTE);
      assert.equal((await h.build.run(payloadFor(id, 42), runtime())).kind, 'retry');
      assert.equal(h.repo.get(id)?.state, 'dispatching');

      github.state.fail = false;
      github.state.listed = true;
      github.state.searched.length = 0;
      assert.equal((await h.build.run(payloadFor(id, 42), runtime())).kind, 'retry', 'now polling');
      assert.equal(h.repo.get(id)?.state, 'running');
      assert.equal(h.repo.get(id)?.runId, 9);
      assert.equal(voids(h), 0);
      assert.deepEqual(github.state.searched.map((s) => s.name), [actionsToken.uuid(approvalId)], 'found by the approval it spent');
      assert.ok((github.state.searched[0]?.since ?? Infinity) <= NOW, 'searched from the first attempt');

      // And it stays followed.
      assert.equal((await h.build.run(payloadFor(id, 42), runtime())).kind, 'retry');
      assert.equal(h.repo.get(id)?.state, 'running');
    } finally {
      h.close();
    }
  });
}

test('a dispatch that started nothing still ends the approval - once GitHub has had time to list the run', async () => {
  const github = blindGithub();
  const h = harness({}, github.overrides);
  try {
    const id = seedDispatching(h.repo, 42);
    await h.build.run(payloadFor(id, 42), runtime());
    h.setApprover(false);

    h.setNow(NOW + MINUTE);
    assert.equal((await h.build.run(payloadFor(id, 42), runtime())).kind, 'retry', 'a minute is too soon to conclude there is none');
    assert.equal(h.repo.get(id)?.state, 'dispatching');
    assert.equal(h.repo.get(id)?.dispatchAttempts, 1, 'and nothing is dispatched meanwhile');

    h.setNow(NOW + 3 * MINUTE);
    assert.equal((await h.build.run(payloadFor(id, 42), runtime())).kind, 'done');
    assert.equal(h.repo.get(id)?.state, 'awaiting_approval');
    assert.equal(voids(h), 1);
  } finally {
    h.close();
  }
});

test('a request cancelled while the run is being looked up stays cancelled', async () => {
  const github = blindGithub();
  let h: Harness | null = null;
  let id: RequestId | null = null;
  const overrides: BuildsOverrides = {
    ...github.overrides,
    async findRunByName(name, since) {
      if (h !== null && id !== null && h.repo.get(id)?.dispatchAttempts === 1 && github.state.listed) h.repo.finish(id, 'cancelled', NOW);
      return (await github.overrides.findRunByName?.(name, since)) ?? Ok(null);
    },
  };
  h = harness({}, overrides);
  try {
    id = seedDispatching(h.repo, 42);
    await h.build.run(payloadFor(id, 42), runtime());
    h.setApprover(false);
    github.state.listed = true;
    assert.equal((await h.build.run(payloadFor(id, 42), runtime())).kind, 'done');
    assert.equal(h.repo.get(id)?.state, 'cancelled');
    assert.equal(h.repo.get(id)?.runId, null);
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------------------
// The row that goes back
// ---------------------------------------------------------------------------------------

test('REDELIVERY: the old job, run again after the request went back, leaves the new card alone', async () => {
  const h = harness();
  try {
    const id = seedDispatching(h.repo, 42);
    h.setApprover(false);
    assert.equal((await h.build.run(payloadFor(id, 42), runtime())).kind, 'done');
    const waiting = h.repo.get(id);
    const posted = h.discord.posted.length;

    assert.equal((await h.build.run(payloadFor(id, 42), runtime(2))).kind, 'done');
    assert.deepEqual(h.repo.get(id), waiting, 'still waiting, on the same card');
    assert.equal(h.discord.posted.length, posted);

    // A new approval still works: the card's nonce is the row's.
    h.setApprover(true);
    assert.equal((await approve(h, id)).kind, 'handoff');
  } finally {
    h.close();
  }
});

test('REDELIVERY BEFORE THE CARD WAS RECORDED: the second run posts it, or nobody could click anything', async () => {
  const h = harness();
  try {
    const id = seedDispatching(h.repo, 42);
    // What the first run had committed when the process died: re-armed, no card yet.
    assert.ok(h.repo.finish(id, 'failed', NOW));
    const nonce = newCardNonce();
    assert.equal(
      h.repo.reopenForApproval({ id, expectVersion: h.repo.get(id)?.version ?? 0, guildId: GUILD, at: NOW, maxConcurrent: SEED_SLOTS, nonce, needsSponsor: false, voided: true }),
      'claimed',
    );
    assert.equal((await h.build.run(payloadFor(id, 42), runtime(2))).kind, 'done');
    assert.equal(h.discord.posted.length, 1);
    assert.deepEqual(headings(h.discord.posted[0]?.view ?? { accent: 'pending', nodes: [] }), ['Build request']);
    assert.equal(h.repo.get(id)?.state, 'awaiting_approval');
    assert.equal(h.repo.get(id)?.nonce, nonce);
  } finally {
    h.close();
  }
});

test('THE NEW CARD IS THE RECORDED ONE, so a later Reject, expiry or cancel edits it and not the dead one', async () => {
  const h = harness();
  try {
    const id = seedDispatching(h.repo, 42);
    h.setApprover(false);
    await h.build.run(payloadFor(id, 42), runtime());
    const row = h.repo.get(id);
    assert.ok(row !== undefined);
    if (row === undefined) return;
    const recorded = surfaceOf(row);
    assert.notEqual(recorded?.messageId, SURFACE.messageId);
    assert.equal(recorded?.messageId, String(h.discord.posted.length), 'the message just posted');
  } finally {
    h.close();
  }
});

test('A SPONSORED BUILD goes back still needing a sponsor, and without the old one', async () => {
  const h = harness();
  try {
    const id = seedAwaiting(h.repo, 42);
    const version = (): number => h.repo.get(id)?.version ?? 0;
    assert.ok(h.repo.markNeedsSponsor({ id, expectVersion: version(), nonce: newCardNonce(), at: NOW }));
    assert.ok(h.repo.setSponsor({ id, expectVersion: version(), sponsorId: '777777777777777777', nonce: newCardNonce(), at: NOW }));
    approveSeeded(h.repo, id);
    h.setApprover(false);
    await h.build.run(payloadFor(id, 42), runtime());
    assert.equal(h.repo.get(id)?.state, 'awaiting_approval');
    assert.equal(h.repo.get(id)?.needsSponsor, 1);
    assert.equal(h.repo.get(id)?.sponsorId, null);
    assert.match(textOf(h.discord.posted.at(-1)?.view ?? { accent: 'pending', nodes: [] }), /Nobody yet - this needs a sponsor/u);
  } finally {
    h.close();
  }
});

test('NOT "DONE" WHEN IT COULD NOT GO BACK: with no slot free the request fails, and says why', async () => {
  const h = harness({ maxConcurrentPerGuild: 1 });
  try {
    const id = seedDispatching(h.repo, 42);
    seedDispatching(h.repo, 43);
    h.setApprover(false);
    const out = await h.build.run(payloadFor(id, 42), runtime());
    assert.equal(out.kind, 'failed');
    assert.equal(out.kind === 'failed' ? out.error.code : '', 'conflict.approval_void');
    assert.equal(h.repo.get(id)?.state, 'failed', 'so /request retry takes it');
    assert.equal(h.discord.posted.length, 0, 'and no card nobody could approve');
  } finally {
    h.close();
  }
});

test('A VOID IS NOT A RETRY: it leaves the retry count alone, and the next approval still gets a job of its own', async () => {
  const h = harness({ maxRetries: 1 });
  try {
    const id = seedDispatching(h.repo, 42);
    const keys = new Set([buildDedupeKey(id, 0, 0, 0)]);
    for (let n = 1; n <= 3; n += 1) {
      h.setApprover(false);
      await h.build.run(payloadFor(id, 42), runtime());
      assert.equal(h.repo.get(id)?.retryCount, 0);
      assert.equal(h.repo.get(id)?.approvalVoids, n);
      h.setApprover(true);
      const out = await approve(h, id);
      assert.equal(out.kind, 'handoff');
      // The voided job may still be live under its own key when this one is queued.
      const key = out.kind === 'handoff' ? out.job.dedupeKey : null;
      assert.ok(key !== null && !keys.has(key), 'a key no earlier job had');
      if (key !== null) keys.add(key);
    }
    assert.ok(h.repo.finish(id, 'failed', NOW));
    const retried = await commandOf(h, 'request retry').handle(invocation({ args: { id }, actorId: APPROVER }));
    assert.equal(retried.kind, 'view', 'the one retry the requester has is still there');
    assert.equal(h.repo.get(id)?.retryCount, 1);
  } finally {
    h.close();
  }
});

test('/request revise clears the approver with the approval it belongs to', () => {
  const h = harness();
  try {
    const id = seedRunning(h.repo, 42, 9);
    assert.equal(h.repo.get(id)?.approverId, APPROVER);
    assert.ok(h.repo.finish(id, 'pr_open', NOW));
    assert.equal(
      h.repo.reopenForRevision({ id, expectVersion: h.repo.get(id)?.version ?? 0, guildId: GUILD, at: NOW, maxConcurrent: SEED_SLOTS, nonce: newCardNonce(), needsSponsor: false }),
      'claimed',
    );
    assert.equal(h.repo.get(id)?.approverId, null);
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------------------
// A request already filed through a link that no longer counts
// ---------------------------------------------------------------------------------------

test('AN IGNORED LINK STOPS REQUESTS ALREADY FILED through it: no Approve, no retry, no dispatch, until the operator links the server', async () => {
  const set = fakeRepoSet([
    { key: 'main', owner: 'acme', repo: 'bot-modules', isDefault: true },
    { key: 'events', owner: 'acme', repo: 'events-modules', isDefault: false },
  ]);
  let link: string | { key: string; linkedBy: string } = 'events';
  const h = harness({}, {}, {}, set, () => link);
  try {
    const waiting = seedAwaiting(h.repo, 42, NOW, GUILD, 'events');
    const failed = seedRunning(h.repo, 43, 9, NOW, 'events');
    assert.ok(h.repo.finish(failed, 'failed', NOW));
    const approved = seedDispatching(h.repo, 44, 'events');
    link = { key: 'events', linkedBy: REQUESTER };

    const code = (out: { readonly kind: string; readonly error?: { readonly code: string } }): string => out.error?.code ?? out.kind;
    assert.equal(code(await approve(h, waiting)), 'config.repos.ignored_link');
    assert.equal(h.repo.get(waiting)?.state, 'awaiting_approval', 'the card stays live');
    const retry = (): Promise<Outcome> => Promise.resolve(commandOf(h, 'request retry').handle(invocation({ args: { id: failed }, actorId: APPROVER })));
    assert.equal(code(await retry()), 'config.repos.ignored_link');
    assert.equal(code(await h.build.run(payloadFor(approved, 44), runtime())), 'config.repos.ignored_link');
    assert.equal(h.repo.get(approved)?.state, 'failed', 'its slot is free, and it can be retried');
    assert.equal(h.neighbours['events']?.builds.dispatched.length, 0);

    // The operator links the server, to the other repository. The requests keep theirs.
    link = 'main';
    assert.equal((await approve(h, waiting)).kind, 'handoff');
    assert.equal((await retry()).kind, 'view');
  } finally {
    h.close();
  }
});

test('THE APPROVAL CARD NAMES THE REPOSITORY when the bot has several, because it may not be the one the server is linked to now', async () => {
  const set = fakeRepoSet([
    { key: 'main', owner: 'acme', repo: 'bot-modules', isDefault: true },
    { key: 'events', owner: 'acme', repo: 'events-modules', isDefault: false },
  ]);
  for (const repoSet of [set, null]) {
    const h = harness({}, {}, {}, repoSet, () => null);
    try {
      const id = seedAwaiting(h.repo, 42, NOW, GUILD, repoSet === null ? 'default' : 'events');
      assert.ok(h.repo.finish(id, 'expired', NOW));
      await commandOf(h, 'request retry').handle(invocation({ args: { id } }));
      const card = h.discord.posted.at(-1)?.view ?? { accent: 'pending', nodes: [] };
      assert.deepEqual(headings(card), ['Build request']);
      assert.equal(fieldNames(card).includes('Repository'), repoSet !== null, 'with one repository the line says nothing');
      assert.equal(textOf(card).includes('acme/events-modules'), repoSet !== null);
    } finally {
      h.close();
    }
  }
});
