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
import type { JsonObject } from '#core/json';
import type { ClickInvocation, Outcome } from '#core/module';
import { actionsToken } from '#core/text';
import type { BuilderGuildAccess } from '#core/ports/repos';
import { Err, Ok } from '#core/result';
import { fakeRepoSet } from '#testing/fakes';
import { matchRunByName, type RunSummary } from '#adapters/github/runs';
import { manualClock } from '#adapters/system/clock';
import { createJobSystem } from '#adapters/system/jobs';
import { silentLogger } from '#adapters/system/logger';
import { createTestDb } from '#adapters/system/testdb';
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
import { RECONCILE_STALE_MS, buildDedupeKey } from '#modules/builder/module';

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

/** The payload the live job of this row carries: it names the approval it was queued for. */
function livePayload(h: Harness, id: RequestId, issueNumber = 42): JsonObject {
  return { ...payloadFor(id, issueNumber), approvalId: h.repo.get(id)?.approvalId ?? '' };
}

/** Void the row's approval, approve it again, and queue the job that click hands off. */
async function voidAndApprove(h: Harness, id: RequestId): Promise<void> {
  h.setApprover(false);
  assert.equal((await h.build.run(livePayload(h, id), runtime())).kind, 'done');
  h.setApprover(true);
  const out = await approve(h, id);
  assert.equal(out.kind, 'handoff');
  if (out.kind !== 'handoff') return;
  assert.equal(out.job.payload['approvalId'], h.repo.get(id)?.approvalId, 'the job names the approval the click just gave');
  h.jobs.enqueue(out.job);
}

const TWO_REPOS = [
  { key: 'main', owner: 'acme', repo: 'bot-modules', isDefault: true },
  { key: 'events', owner: 'acme', repo: 'events-modules', isDefault: false },
];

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
      await h.build.run(livePayload(h, id), runtime());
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
  const set = fakeRepoSet(TWO_REPOS);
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
    // THE APPROVED ONE goes back on a card, like any void approval: not the requester's doing, so
    // not one of their retries.
    assert.equal(code(await h.build.run(payloadFor(approved, 44), runtime())), 'done');
    assert.equal(h.repo.get(approved)?.state, 'awaiting_approval');
    assert.equal(h.repo.get(approved)?.retryCount, 0);
    const card = h.discord.posted.at(-1)?.view ?? { accent: 'pending', nodes: [] };
    assert.match(textOf(card), /link to a repository does not count, so it was not built\. The bot operator has to run `\/repo use` here first/u);
    assert.equal(code(await approve(h, approved)), 'config.repos.ignored_link', 'and approving it again has to wait for the link');
    assert.equal(h.neighbours['events']?.builds.dispatched.length, 0);

    // The operator links the server, to the other repository. The requests keep theirs.
    link = 'main';
    assert.equal((await approve(h, waiting)).kind, 'handoff');
    assert.equal((await approve(h, approved)).kind, 'handoff');
    assert.ok(h.repo.finish(waiting, 'done', NOW));
    assert.equal((await retry()).kind, 'view');
  } finally {
    h.close();
  }
});

test('THE APPROVAL CARD NAMES THE REPOSITORY when the bot has several, because it may not be the one the server is linked to now', async () => {
  const set = fakeRepoSet(TWO_REPOS);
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

test('THE VOIDED CARD names the repository too', async () => {
  const h = harness({}, {}, {}, fakeRepoSet(TWO_REPOS), () => null);
  try {
    const id = seedDispatching(h.repo, 42, 'events');
    h.setApprover(false);
    await h.build.run(livePayload(h, id), runtime());
    assert.match(textOf(h.discord.posted.at(-1)?.view ?? { accent: 'pending', nodes: [] }), /acme\/events-modules/u);
  } finally {
    h.close();
  }
});

// ---------------------------------------------------------------------------------------
// The lookup: when, and which run
// ---------------------------------------------------------------------------------------

test('OUT OF ATTEMPTS IS NOT PROOF NOTHING RAN: one lost reply is enough, so the run is looked up before the request fails', async () => {
  for (const listed of [true, false]) {
    const github = blindGithub();
    const h = harness({ maxDispatchAttempts: 1 }, { ...github.overrides, dispatch: async () => Err(errors.upstream('github', 502, 'Try again.')) });
    try {
      const id = seedDispatching(h.repo, 42);
      await h.build.run(livePayload(h, id), runtime());
      assert.equal(h.repo.get(id)?.dispatchAttempts, 1);
      assert.equal((await h.build.run(livePayload(h, id), runtime())).kind, 'retry', 'too soon to say');
      github.state.listed = listed;
      h.setNow(NOW + 3 * MINUTE);
      const out = await h.build.run(livePayload(h, id), runtime());
      assert.equal(out.kind, listed ? 'retry' : 'failed');
      assert.equal(h.repo.get(id)?.state, listed ? 'running' : 'failed');
      assert.equal(h.repo.get(id)?.runId, listed ? 9 : null);
    } finally {
      h.close();
    }
  }
});

test('THE WAIT RUNS FROM THE LAST ATTEMPT, because that is the run that may not be listed yet', async () => {
  const github = blindGithub();
  const h = harness({}, github.overrides);
  try {
    const id = seedDispatching(h.repo, 42);
    await h.build.run(livePayload(h, id), runtime());
    h.setNow(NOW + 10 * MINUTE);
    await h.build.run(livePayload(h, id), runtime());
    assert.equal(h.repo.get(id)?.dispatchAttempts, 2);
    h.setApprover(false);
    h.setNow(NOW + 11 * MINUTE);
    assert.equal((await h.build.run(livePayload(h, id), runtime())).kind, 'retry');
    assert.equal(h.repo.get(id)?.state, 'dispatching');
    h.setNow(NOW + 13 * MINUTE);
    assert.equal((await h.build.run(livePayload(h, id), runtime())).kind, 'done');
    assert.equal(h.repo.get(id)?.state, 'awaiting_approval');
  } finally {
    h.close();
  }
});

test('A NEW APPROVAL DURING THE LOOKUP keeps its row: the old run is not pinned on it', async () => {
  const github = blindGithub();
  let during: (() => void) | null = null;
  const h = harness({}, {
    ...github.overrides,
    async findRunByName() {
      during?.();
      return Ok(during === null ? null : { runId: 9, runUrl: url(RUN_URL) });
    },
  });
  try {
    const id = seedDispatching(h.repo, 42);
    const payload = livePayload(h, id);
    await h.build.run(payload, runtime());
    h.setApprover(false);
    during = () => {
      h.repo.finish(id, 'failed', NOW);
      const version = h.repo.get(id)?.version ?? 0;
      assert.equal(h.repo.reopenForApproval({ id, expectVersion: version, guildId: GUILD, at: NOW, maxConcurrent: SEED_SLOTS, nonce: newCardNonce(), needsSponsor: false }), 'claimed');
      approveSeeded(h.repo, id);
    };
    assert.equal((await h.build.run(payload, runtime())).kind, 'done');
    assert.equal(h.repo.get(id)?.state, 'dispatching');
    assert.equal(h.repo.get(id)?.runId, null);
    assert.equal(voids(h), 0);
  } finally {
    h.close();
  }
});

test('SEVERAL RUNS ON ONE APPROVAL: the poller goes straight to the first, and never round the refused ones', async () => {
  const runs = (ids: readonly number[], approvalId: string): RunSummary[] =>
    ids.map((id) => ({ id, name: `agent x approval ${approvalId}`, event: 'workflow_dispatch', createdAtMs: NOW + id, htmlUrl: `https://github.com/o/r/actions/runs/${String(id)}` }) as RunSummary);
  for (const real of [true, false]) {
    let listed: RunSummary[] = [];
    let approvalId = '';
    const h = harness({}, {
      async findRunByName(_name, since, exclude, pick) {
        const hit = matchRunByName(listed, approvalId, since, exclude ?? null, pick);
        return Ok(hit === null ? null : { runId: hit.id, runUrl: url(hit.htmlUrl) });
      },
      runStatus: async (runId) => (runId === 100 ? okStatus('in-progress', RUN_URL) : Ok({ kind: 'failure', runUrl: null, detail: 'failure' })),
    });
    try {
      const id = seedRunning(h.repo, 42, 102);
      approvalId = h.repo.get(id)?.approvalId ?? '';
      listed = runs(real ? [102, 101, 100] : [102, 101], approvalId);
      h.builds.report = { failedStep: 'approval_replayed', stop: null, turns: null, pushed: null, agent: null };
      const followed: (number | null | undefined)[] = [];
      let last = 'retry';
      for (let i = 0; i < 4 && last === 'retry'; i += 1) {
        last = (await h.build.run(livePayload(h, id), runtime())).kind;
        followed.push(h.repo.get(id)?.runId);
      }
      // With no accepted run in the list the search still ends, at the earliest refusal.
      assert.deepEqual(followed, real ? [100, 100, 100, 100] : [101, 101]);
      assert.equal(h.repo.get(id)?.state, real ? 'running' : 'failed');
    } finally {
      h.close();
    }
  }
});

test('A GRANT REVOKED, OR A LINK THAT STOPS COUNTING, WHILE THE PASS TALKS TO GITHUB is caught right before the dispatch', async () => {
  for (const reason of ['approver', 'link'] as const) {
    let takeBack = (): void => undefined;
    let ignored = false;
    const h = harness({}, {
      async verifyGates() {
        takeBack();
        return Ok(undefined);
      },
    }, {}, null, () => (ignored ? { key: 'default', linkedBy: REQUESTER } : null));
    try {
      takeBack = () => {
        if (reason === 'approver') h.setApprover(false);
        else ignored = true;
      };
      const id = seedDispatching(h.repo, 42);
      assert.equal((await h.build.run(livePayload(h, id), runtime())).kind, 'done');
      assert.equal(h.dispatched.length, 0);
      assert.equal(h.builds.signed.length, 0);
      assert.equal(h.repo.get(id)?.state, 'awaiting_approval');
      assert.equal(h.repo.get(id)?.dispatchAttempts, 0);
      assert.equal(h.audit.entries.find((e) => e.action === 'builder.approval_void')?.detail?.['reason'], reason);
    } finally {
      h.close();
    }
  }
});

// ---------------------------------------------------------------------------------------
// A job that outlived its approval
// ---------------------------------------------------------------------------------------

test('BURIED AFTER ITS DEADLINE, by the real runner: the approval card the request went back to stays live', async () => {
  const h = harness();
  try {
    const id = seedDispatching(h.repo, 42);
    const clock = manualClock();
    const system = createJobSystem({ db: createTestDb(), clock, logger: silentLogger(), jobs: new Map([['builder:build', h.build]]) });
    const queued = system.portFor('builder').enqueue({ type: 'build', payload: livePayload(h, id), runAfterMs: clock.now(), deadlineAtMs: clock.now() + 1_000, dedupeKey: 'k' });
    assert.ok(queued.ok);

    // The first process re-armed the row and drew the card, and died before the runner heard.
    h.setApprover(false);
    await h.build.run(livePayload(h, id), runtime());
    const waiting = h.repo.get(id);
    const drawn = h.discord.drawn.length;

    clock.advance(10_000);
    await system.tick();
    await system.drain();
    assert.equal(system.stats().dead, 1, 'the runner did bury it');
    assert.deepEqual(h.repo.get(id), waiting);
    assert.equal(h.discord.drawn.length, drawn, 'no "Build failed" over a request that is waiting');
    h.setApprover(true);
    assert.equal((await approve(h, id)).kind, 'handoff');
  } finally {
    h.close();
  }
});

test('BURIED BEFORE THE CARD WAS RECORDED: it is posted, as a second run would have', async () => {
  const h = harness();
  try {
    const id = seedDispatching(h.repo, 42);
    const payload = livePayload(h, id);
    assert.ok(h.repo.finish(id, 'failed', NOW));
    h.repo.reopenForApproval({ id, expectVersion: h.repo.get(id)?.version ?? 0, guildId: GUILD, at: NOW, maxConcurrent: SEED_SLOTS, nonce: newCardNonce(), needsSponsor: false, voided: true });
    await h.build.onDead(payload, errors.timeout('builder.build', 1, 'x'), runtime());
    assert.equal(h.repo.get(id)?.state, 'awaiting_approval');
    assert.deepEqual(h.discord.posted.map((p) => headings(p.view)), [['Build request']]);
  } finally {
    h.close();
  }
});

test('A NEWER APPROVAL HAS ITS OWN JOB: the old one neither builds it nor fails it, whether or not its payload names an approval', async () => {
  for (const named of [true, false]) {
    const h = harness();
    try {
      const id = seedDispatching(h.repo, 42);
      const old = named ? livePayload(h, id) : payloadFor(id, 42);
      await voidAndApprove(h, id);
      const drawn = h.discord.drawn.length;

      assert.equal((await h.build.run(old, runtime(2))).kind, 'done');
      assert.equal(h.dispatched.length, 0, 'the old job does not spend the new approval');
      await h.build.onDead(old, errors.timeout('builder.build', 1, 'x'), runtime());
      assert.equal(h.repo.get(id)?.state, 'dispatching');

      await h.build.run(livePayload(h, id), runtime());
      assert.equal(h.repo.get(id)?.state, 'running', 'the new job builds it');
      await h.build.onDead(old, errors.timeout('builder.build', 1, 'x'), runtime());
      assert.equal(h.repo.get(id)?.state, 'running');
      assert.equal(h.discord.posted.length, 1, 'and nobody is told it failed');
      assert.ok(h.discord.drawn.length >= drawn);
    } finally {
      h.close();
    }
  }
});

test('A REQUEST THAT ENDED ANOTHER WAY is not re-announced as a failure, but one this job failed is', async () => {
  for (const state of ['cancelled', 'pr_open', 'done', 'failed'] as const) {
    const h = harness();
    try {
      const id = seedRunning(h.repo, 42, 9);
      const payload = livePayload(h, id);
      assert.ok(h.repo.finish(id, state, NOW));
      await h.build.onDead(payload, errors.timeout('builder.build', 1, 'x'), runtime());
      assert.equal(h.repo.get(id)?.state, state);
      assert.deepEqual(h.discord.drawn.map(headings), state === 'failed' ? [['Build failed']] : []);
    } finally {
      h.close();
    }
  }
});

// ---------------------------------------------------------------------------------------
// The job key, everywhere it is computed
// ---------------------------------------------------------------------------------------

test('EVERY PATH FINDS THE JOB OF A RE-APPROVED BUILD: reconcile, cancel, a cancelled revision and a retry', async () => {
  for (const path of ['reconcile', 'cancel', 'cancel-revision', 'retry'] as const) {
    const h = harness();
    try {
      const revised = path === 'cancel-revision' ? 1 : 0;
      const id = revised === 1 ? seedRunning(h.repo, 42, 9) : seedDispatching(h.repo, 42);
      if (revised === 1) {
        assert.ok(h.repo.finish(id, 'pr_open', NOW));
        assert.equal(h.repo.reopenForRevision({ id, expectVersion: h.repo.get(id)?.version ?? 0, guildId: GUILD, at: NOW, maxConcurrent: SEED_SLOTS, nonce: newCardNonce(), needsSponsor: false }), 'claimed');
        approveSeeded(h.repo, id);
      }
      await voidAndApprove(h, id);
      const key = buildDedupeKey(id, 0, revised, 1);
      assert.equal(h.jobs.enqueued.at(-1)?.dedupeKey, key);

      if (path === 'reconcile') {
        h.setNow(NOW + RECONCILE_STALE_MS + MINUTE);
        await h.installed.reconcile?.();
        assert.equal(h.jobs.enqueued.at(-1)?.dedupeKey, key, 'the key the live job has, so it is found and not doubled');
        assert.equal(h.jobs.enqueued.length, 2);
        assert.equal(h.jobs.enqueued.at(-1)?.payload['approvalId'], h.repo.get(id)?.approvalId);
      } else if (path === 'retry') {
        assert.ok(h.repo.finish(id, 'failed', NOW));
        assert.equal((await commandOf(h, 'request retry').handle(invocation({ args: { id }, actorId: APPROVER }))).kind, 'view');
        assert.equal(h.jobs.enqueued.at(-1)?.dedupeKey, buildDedupeKey(id, 1, 0, 1));
        assert.equal(h.jobs.enqueued.at(-1)?.payload['approvalId'], h.repo.get(id)?.approvalId);
      } else {
        await commandOf(h, 'request cancel').handle(invocation({ args: { id } }));
        assert.equal(h.audit.entries.at(-1)?.detail?.['stoppedPolling'], true, 'the live job was found and stopped');
      }
    } finally {
      h.close();
    }
  }
});
