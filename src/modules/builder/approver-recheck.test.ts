/**
 * AN APPROVAL IS ONLY AS GOOD AS THE APPROVER, at the moment money is spent.
 *
 * THE HOLE THESE TESTS PIN SHUT. Grants of `builder.approve` that a server manager made stopped
 * counting, but the requests approved with them did not: a `failed` one could be re-dispatched by
 * its own requester through `/request retry`, and one still in `dispatching` at the upgrade was
 * simply built. So a retry dispatches only for somebody who could click Approve on it now, and the
 * dispatch pass asks again about whoever approved.
 *
 * The grants here go through the REAL access adapter, because which rows count is the subject.
 */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { permissionRef } from '#core/policy';
import type { Outcome } from '#core/module';
import type { RequestId } from '#core/ids';
import { createAccess, type AccessControl } from '#adapters/system/access';
import { manualClock } from '#adapters/system/clock';
import { silentLogger } from '#adapters/system/logger';
import { createSettings } from '#adapters/system/settings';
import { createTestDb } from '#adapters/system/testdb';
import {
  APPROVER,
  GUILD,
  HOUR,
  NOW,
  REQUESTER,
  approveSeeded,
  commandOf,
  guildId,
  harness,
  headings,
  invocation,
  payloadFor,
  runtime,
  seedAwaiting,
  seedDispatching,
  seedRunning,
  textOf,
  userId,
  type Harness,
} from '#modules/builder/harness.test';

const OPERATOR = '200000000000000001';
const MANAGER = '200000000000000002';
const APPROVE = permissionRef('builder', 'approve');

/** The access adapter as main wires it, and a way to write a row from before the rule existed. */
function realAccess(): { readonly access: AccessControl; grantUnderOldRule(to: string, by: string): void } {
  const db = createTestDb();
  const clock = manualClock();
  const logger = silentLogger();
  const deps = {
    db,
    clock,
    logger,
    settings: createSettings({ db, clock, logger }),
    fallbacks: (key: string) => (key === 'builder.approve' ? ('nobody' as const) : ('everyone' as const)),
    operatorId: OPERATOR,
  };
  const access = createAccess({ ...deps, operatorGranted: (key) => key === 'builder.approve' });
  const before = createAccess({ ...deps, operatorGranted: () => false });
  return {
    access,
    grantUnderOldRule: (to, by) => {
      assert.ok(before.grant(guildId(GUILD), APPROVE, { kind: 'user', id: userId(to) }, userId(by)).ok);
      access.invalidate();
    },
  };
}

function rig(config: unknown = {}): { readonly h: Harness; readonly access: AccessControl; grantUnderOldRule(to: string, by: string): void } {
  const real = realAccess();
  return { ...real, h: harness(config, {}, {}, null, null, undefined, real.access) };
}

function operatorGrants(access: AccessControl, to: string): void {
  assert.ok(access.grant(guildId(GUILD), APPROVE, { kind: 'user', id: userId(to) }, userId(OPERATOR)).ok);
}

function retry(h: Harness, id: RequestId, actorId: string): Promise<Outcome> {
  return commandOf(h, 'request retry').handle(invocation({ args: { id }, actorId }));
}

/** The last job queued, run the way the runner would. */
async function runQueued(h: Harness): Promise<void> {
  const job = h.jobs.enqueued.at(-1);
  assert.ok(job !== undefined, 'a build job was queued');
  if (job !== undefined) await h.build.run(job.payload, runtime());
}

/** Back on a card, with nothing of the old approval left on the row, and nothing spent. */
function assertWaiting(h: Harness, id: RequestId): void {
  const row = h.repo.get(id);
  assert.equal(row?.state, 'awaiting_approval');
  assert.equal(row?.approvalId, null);
  assert.equal(row?.approverId, null);
  assert.equal(h.dispatched.length, 0, 'nothing dispatched');
  assert.equal(h.builds.signed.length, 0, 'nothing signed');
}

test('A SELF-APPROVED FAILED BUILD cannot be retried into dispatch: not by its requester, not by the account that approved it', async () => {
  for (const actorId of [REQUESTER, APPROVER]) {
    const { h, grantUnderOldRule } = rig();
    try {
      // The requester manages the server and gave a second account of theirs builder.approve.
      grantUnderOldRule(APPROVER, REQUESTER);
      const id = seedRunning(h.repo, 42, 9);
      assert.ok(h.repo.finish(id, 'failed', NOW));

      const out = await retry(h, id, actorId);
      if (actorId === APPROVER) {
        assert.equal(out.kind === 'fail' ? out.error.kind : out.kind, 'forbidden', 'an ignored grant does not even reach somebody else\'s request');
        assert.equal(h.repo.get(id)?.state, 'failed');
      } else {
        assert.equal(out.kind, 'view');
        assertWaiting(h, id);
        const card = h.discord.posted.at(-1)?.view;
        assert.ok(card !== undefined);
        if (card === undefined) return;
        assert.deepEqual(headings(card), ['Build request'], 'a new card, not an edit of the failed one');
        assert.match(textOf(card), /running it again is a new build, and that needs an approver/u);
      }
      assert.equal(h.jobs.enqueued.length, 0, 'and nothing queued');
    } finally {
      h.close();
    }
  }
});

test('an approver\'s retry still dispatches, and so does the owner\'s, who holds no grant', async () => {
  for (const actorId of [APPROVER, OPERATOR]) {
    const { h, access } = rig();
    try {
      operatorGrants(access, APPROVER);
      const id = seedRunning(h.repo, 42, 9);
      assert.ok(h.repo.finish(id, 'failed', NOW));
      const inv = invocation({ args: { id }, actorId });
      const out = await commandOf(h, 'request retry').handle({ ...inv, actor: { ...inv.actor, isAppOwner: actorId === OPERATOR } });
      assert.equal(out.kind, 'view');
      assert.equal(h.repo.get(id)?.approverId, actorId, 'the retry is their approval');
      // No interaction here: the job knows the owner by id alone.
      await runQueued(h);
      assert.equal(h.dispatched.length, 1);
    } finally {
      h.close();
    }
  }
});

test('SEPARATION OF DUTY covers the retry: an approver\'s own failed request goes to another approver, unless self-approval is on', async () => {
  for (const allowSelfApproval of [false, true]) {
    const { h, access } = rig({ allowSelfApproval });
    try {
      operatorGrants(access, REQUESTER);
      const id = seedRunning(h.repo, 42, 9);
      assert.ok(h.repo.finish(id, 'failed', NOW));
      assert.equal((await retry(h, id, REQUESTER)).kind, 'view');
      assert.equal(h.repo.get(id)?.state, allowSelfApproval ? 'dispatching' : 'awaiting_approval');
    } finally {
      h.close();
    }
  }
});

test('APPROVED BEFORE THE UPGRADE, NOT YET DISPATCHED: it goes back for approval on a new card, and a real approver can still build it', async () => {
  const { h, access, grantUnderOldRule } = rig();
  try {
    grantUnderOldRule(APPROVER, MANAGER);
    const id = seedDispatching(h.repo, 42);
    const before = h.repo.get(id);

    assert.equal((await h.build.run(payloadFor(id, 42), runtime())).kind, 'done', 'this job ends; the next approval queues its own');
    assertWaiting(h, id);
    assert.equal(h.builds.gateChecks, 0, 'refused before GitHub was asked anything');
    const row = h.repo.get(id);
    assert.notEqual(row?.nonce, before?.nonce, 'the old card is inert');
    const posted = h.discord.posted.at(-1);
    assert.match(posted === undefined ? '' : textOf(posted.view), /that approver may no longer approve builds here/u);
    assert.equal(posted?.view.mentionUserId, REQUESTER, 'and the requester hears about it');
    const voided = h.audit.entries.find((e) => e.action === 'builder.approval_void');
    assert.equal(voided?.detail?.['approverId'], APPROVER);
    assert.equal(voided?.detail?.['approvalId'], before?.approvalId);

    operatorGrants(access, APPROVER);
    approveSeeded(h.repo, id);
    await h.build.run({ ...payloadFor(id, 42), approvalId: h.repo.get(id)?.approvalId ?? '' }, runtime());
    assert.equal(h.dispatched.length, 1, 'the same person, once the owner has appointed them');
  } finally {
    h.close();
  }
});

test('A GRANT REVOKED WHILE THE BUILD WAITS stops it too, for a job that was already queued', async () => {
  const { h, access } = rig();
  try {
    operatorGrants(access, APPROVER);
    const id = seedDispatching(h.repo, 42);
    assert.ok(access.revoke(guildId(GUILD), APPROVE, { kind: 'user', id: userId(APPROVER) }).ok);
    await h.build.run(payloadFor(id, 42), runtime());
    assertWaiting(h, id);
  } finally {
    h.close();
  }
});

test('A ROW FROM BEFORE THE COLUMN is judged by its job\'s payload, and one that names nobody is not built', async () => {
  const old = (h: Harness): RequestId => {
    const id = seedDispatching(h.repo, 42);
    h.forgetApprover(id);
    return id;
  };
  const { h, access } = rig();
  try {
    operatorGrants(access, APPROVER);
    const unnamed = old(h);
    await h.build.run(payloadFor(unnamed, 42), runtime());
    assertWaiting(h, unnamed);
  } finally {
    h.close();
  }
  const second = rig();
  try {
    operatorGrants(second.access, APPROVER);
    const id = old(second.h);
    await second.h.build.run({ ...payloadFor(id, 42), approverId: APPROVER }, runtime());
    assert.equal(second.h.dispatched.length, 1);
  } finally {
    second.h.close();
  }
});

test('THE ROW NAMES THE APPROVER, not the job payload, when they differ', async () => {
  const STRANGER = '888888888888888888';
  for (const [onRow, inPayload, builds] of [[APPROVER, STRANGER, true], [STRANGER, APPROVER, false]] as const) {
    const { h, access } = rig();
    try {
      operatorGrants(access, APPROVER);
      const id = seedAwaiting(h.repo, 42);
      approveSeeded(h.repo, id, NOW, 'default', onRow);
      await h.build.run({ ...payloadFor(id, 42), approverId: inPayload }, runtime());
      assert.equal(h.dispatched.length, builds ? 1 : 0);
    } finally {
      h.close();
    }
  }
});

test('SELF-APPROVAL ON DOES NOT MAKE ANYBODY AN APPROVER: a requester without the grant still only gets a card', async () => {
  const { h } = rig({ allowSelfApproval: true });
  try {
    const id = seedRunning(h.repo, 42, 9);
    assert.ok(h.repo.finish(id, 'failed', NOW));
    assert.equal((await retry(h, id, REQUESTER)).kind, 'view');
    assertWaiting(h, id);
    assert.equal(h.jobs.enqueued.length, 0);
  } finally {
    h.close();
  }
});

test('A BUILD ALREADY RUNNING is followed to its end, whoever approved it: the money is spent', async () => {
  const { h, grantUnderOldRule } = rig();
  try {
    grantUnderOldRule(APPROVER, MANAGER);
    const id = seedRunning(h.repo, 42, 9);
    const out = await h.build.run(payloadFor(id, 42), runtime(1, NOW + HOUR));
    assert.notEqual(h.repo.get(id)?.state, 'awaiting_approval');
    assert.notEqual(out.kind, 'failed');
  } finally {
    h.close();
  }
});
