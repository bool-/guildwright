/**
 * WHERE BUILDS MAY START: only in a server the OPERATOR allowed.
 *
 * THE HOLE THESE TESTS PIN SHUT. Permissions are per server, and in a server somebody created they
 * are its manager: they can grant `builder.approve` to a second account of theirs. An unlinked
 * server resolves to the default repository. So inviting the bot used to be enough to run a prompt
 * of your choosing against the operator's private repository. `ReposPort.builderAccess` is the one
 * answer a server's own managers cannot write, and every path that files, funds, approves or
 * dispatches asks it.
 *
 * The harness's approver holds `builder.approve` throughout, exactly as the second account would.
 */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { fakeEnvironmentName, fakeRepoSet } from '#testing/fakes';
import { newCardNonce, newRequestId, toCardNonce, type RequestId } from '#core/ids';
import type { Outcome } from '#core/module';
import type { JsonObject } from '#core/json';
import { REPO_TARGET_SETTING, builderGuildAccess, readRepoTarget, type SettingsReader } from '#core/ports/repos';
import {
  CHANNEL,
  GUILD,
  NOW,
  REQUESTER,
  SURFACE,
  channelId,
  commandOf,
  guildId,
  harness,
  invocation,
  okStatus,
  payloadFor,
  progress,
  requestForm,
  runtime,
  seedAwaiting,
  seedDispatching,
  seedRunning,
  submission,
  userId,
  type Harness,
} from '#modules/builder/harness.test';

const APPROVER = '555555555555555555';
const SPONSOR = '777777777777777777';
const OPERATOR = '200000000000000001';
const REFUSED = 'conflict.builder_guild';

/** A harness whose allow-list can change mid-test, the way a restart with a new `.env` changes it. */
function gated(allowed: boolean, overrides: Parameters<typeof harness>[1] = {}): { readonly h: Harness; allow(yes: boolean): void } {
  let open = allowed;
  const h = harness({}, overrides, {}, null, null, () => (open ? { allowed: true, via: 'configured' } : { allowed: false }));
  return {
    h,
    allow: (yes) => {
      open = yes;
    },
  };
}

function press(h: Harness, id: RequestId, name: 'approve' | 'reject' | 'sponsor', actorId: string): Promise<Outcome> {
  const spec = h.installed.actions.find((a) => a.name === name);
  assert.ok(spec !== undefined, `the builder declares a ${name} action`);
  if (spec === undefined) throw new Error('unreachable');
  const nonce = toCardNonce(h.repo.get(id)?.nonce ?? '');
  return spec.handle({
    id: newRequestId(NOW),
    actor: { userId: userId(actorId), roleIds: [], isAppOwner: false, memberPermissions: 0n, appPermissions: 0n },
    space: { guildId: guildId(GUILD), channelId: channelId(CHANNEL) },
    ref: { moduleId: 'builder', action: name, entityId: id, nonce: nonce.ok ? nonce.value : newCardNonce() },
    surface: SURFACE,
    progress: progress(),
    at: NOW,
  });
}

function codeOf(out: Outcome): string {
  return out.kind === 'fail' ? out.error.code : `not refused: ${out.kind}`;
}

/** Nothing reached GitHub and nothing was queued: the property every refusal below must have. */
function assertUntouched(h: Harness): void {
  assert.equal(h.issues.created.length, 0, 'no issue filed');
  assert.equal(h.builds.gateChecks, 0, 'GitHub was not asked anything');
  assert.equal(h.dispatched.length, 0, 'nothing dispatched');
  assert.equal(h.jobs.enqueued.length, 0, 'nothing queued');
}

test('A STRANGER\'S SERVER: /request new opens no modal and a submission files nothing, though the server resolves to the default repository', async () => {
  const { h } = gated(false);
  try {
    assert.equal(codeOf(await commandOf(h, 'request new').handle(invocation())), REFUSED);
    // The modal's submission is a separate door: it can arrive from a modal opened earlier.
    const out = await requestForm(h).handle(submission());
    assert.equal(codeOf(out), REFUSED);
    assert.match(out.kind === 'fail' ? out.error.nextStep : '', new RegExp(`add ${GUILD} to BUILDER_GUILD_IDS`, 'u'));
    assert.equal(h.repo.inFlightForGuild(GUILD), 0, 'no slot claimed');
    assertUntouched(h);
  } finally {
    h.close();
  }
});

test('A LINK IS NOT PERMISSION: a server linked by its own manager is refused; the same link made by the operator builds', async () => {
  const set = fakeRepoSet([{ key: 'main', owner: 'acme', repo: 'bot-modules', isDefault: true }]);
  let link: JsonObject = { key: 'main', linkedBy: APPROVER };
  const settings: SettingsReader = { get: (_g, key) => (key === REPO_TARGET_SETTING ? link : undefined) };
  const h = harness({}, {}, {}, set, (g) => readRepoTarget(settings, g), builderGuildAccess({ configuredGuildIds: [], operatorId: OPERATOR, settings }));
  try {
    assert.equal(codeOf(await requestForm(h).handle(submission())), REFUSED);
    assertUntouched(h);
    link = { key: 'main', linkedBy: OPERATOR };
    assert.equal((await requestForm(h).handle(submission())).kind, 'view', 'filed');
    assert.equal(h.issues.created.length, 1);
  } finally {
    h.close();
  }
});

test('APPROVE is refused for a holder of builder.approve, and the request stays exactly where it was', async () => {
  const { h, allow } = gated(false);
  try {
    const id = seedAwaiting(h.repo, 42);
    const before = h.repo.get(id);
    assert.equal(codeOf(await press(h, id, 'approve', APPROVER)), REFUSED);
    assert.deepEqual(h.repo.get(id), before, 'no approval id minted, no slot claimed');
    assertUntouched(h);
    // The very same click, once the operator allows the server: the refusal was the allow-list.
    allow(true);
    assert.equal((await press(h, id, 'approve', APPROVER)).kind, 'handoff');
  } finally {
    h.close();
  }
});

test('SPONSOR is refused, but a sponsor can still withdraw after the server was taken off the list', async () => {
  const { h, allow } = gated(true);
  try {
    h.builds.environments.delete(fakeEnvironmentName(REQUESTER));
    h.builds.environments.set(fakeEnvironmentName(SPONSOR), ['ANTHROPIC_API_KEY']);
    assert.equal((await requestForm(h).handle(submission())).kind, 'view');
    const id = h.repo.recentForRequester(GUILD, REQUESTER, 1)[0]?.id;
    assert.ok(id !== undefined);
    if (id === undefined) return;

    allow(false);
    assert.equal(codeOf(await press(h, id, 'sponsor', SPONSOR)), REFUSED);
    assert.equal(h.repo.get(id)?.sponsorId, null);

    allow(true);
    assert.equal((await press(h, id, 'sponsor', SPONSOR)).kind, 'view');
    assert.equal(h.repo.get(id)?.sponsorId, SPONSOR);
    allow(false);
    assert.equal((await press(h, id, 'sponsor', SPONSOR)).kind, 'view', 'withdrawing puts nobody on a bill');
    assert.equal(h.repo.get(id)?.sponsorId, null);
  } finally {
    h.close();
  }
});

test('/request retry and /request revise are refused before anything is re-armed', async () => {
  const { h } = gated(false);
  try {
    const failed = seedRunning(h.repo, 42, 9);
    assert.ok(h.repo.finish(failed, 'failed', NOW));
    const opened = seedRunning(h.repo, 43, 10);
    assert.ok(h.repo.finish(opened, 'pr_open', NOW));

    assert.equal(codeOf(await commandOf(h, 'request retry').handle(invocation({ args: { id: failed } }))), REFUSED);
    assert.equal(codeOf(await commandOf(h, 'request revise').handle(invocation({ args: { id: opened, feedback: 'Call it /pong.' } }))), REFUSED);
    assert.equal(h.repo.get(failed)?.state, 'failed');
    assert.equal(h.repo.get(opened)?.state, 'pr_open');
    assertUntouched(h);
  } finally {
    h.close();
  }
});

test('THE DISPATCH PASS asks again: a request approved before the server was refused is finished, not dispatched', async () => {
  const { h } = gated(false);
  try {
    const id = seedDispatching(h.repo, 42);
    const out = await h.build.run(payloadFor(id, 42), runtime());
    assert.equal(out.kind, 'failed');
    assert.equal(out.kind === 'failed' ? out.error.code : '', REFUSED);
    assert.equal(out.kind === 'failed' ? out.error.retryable : true, false, 'dead-letters now rather than asking for six hours');
    assert.equal(h.repo.get(id)?.state, 'failed', 'its slot comes back, and /request retry works once the server is allowed');
    assertUntouched(h);
  } finally {
    h.close();
  }
});

test('WORK ALREADY PAID FOR OR BEING ENDED is not stranded: a running build is polled, and reject and cancel still work', async () => {
  const { h } = gated(false, { runStatus: () => okStatus('in-progress', null) });
  try {
    const running = seedRunning(h.repo, 42, 9);
    assert.equal((await h.build.run(payloadFor(running, 42), runtime())).kind, 'retry', 'still polling');
    assert.equal(h.repo.get(running)?.state, 'running');

    const waiting = seedAwaiting(h.repo, 43);
    assert.notEqual((await press(h, waiting, 'reject', APPROVER)).kind, 'fail');
    assert.equal(h.repo.get(waiting)?.state, 'rejected');

    const unwanted = seedAwaiting(h.repo, 44);
    assert.equal((await commandOf(h, 'request cancel').handle(invocation({ args: { id: unwanted } }))).kind, 'view');
    assert.equal(h.repo.get(unwanted)?.state, 'cancelled');
  } finally {
    h.close();
  }
});
