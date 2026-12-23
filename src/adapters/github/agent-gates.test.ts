/**
 * WHAT THE AGENT RUN CHECKS AFTER THE AGENT, AND WHERE IT CHECKS IT.
 *
 * Three holes in `.github/workflows/agent-implement-request.yml`, each closed by a line of shell
 * that nothing else in the repository would notice going missing:
 *
 *  1. A PUSH THAT IS NOT TO THE AGENT'S OWN BRANCH. The path gate read the diff of
 *     `agent/req-<id>`, and when that branch did not exist it said "nothing to check" and passed.
 *     An agent steered into `git push origin HEAD:main` therefore left a green run and unreviewed
 *     code on the base branch. Branch protection stops that push; a private repository on a free
 *     plan has none. So the refs are recorded before the agent and compared after it.
 *
 *  2. A PATH THE PATTERN COULD NOT SEE. `git diff --name-only` quotes a non-ASCII path
 *     (`".github/workflows/\303\251.yml"`) and the leading quote defeats `^` and `(^|/)`; and it
 *     lists a rename under its new name only, so moving `ci.yml` out of `.github/` showed nothing
 *     under `.github/` at all.
 *
 *  3. THE JOB'S TOKEN IN THE AGENT'S CHECKOUT. The gate ran `git` with this job's token inside the
 *     working tree the agent had just been writing to, whose `.git/config` and hooks are the
 *     agent's to edit.
 *
 * The first and third are asserted as TEXT, the way `agent-workflow.test.ts` asserts the rest of
 * this file: nothing here can dispatch a workflow. The second is also RUN - the exact listing
 * command and the exact pattern the workflow uses, against a real repository - because "the
 * pattern is right" is a claim about grep and git, not about YAML.
 */

import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const AGENT_WORKFLOW_PATH = '.github/workflows/agent-implement-request.yml';
const WORKFLOWS = [AGENT_WORKFLOW_PATH, '.github/workflows/ci.yml', 'template/.github/workflows/ci.yml'] as const;

const agent = readFileSync(AGENT_WORKFLOW_PATH, 'utf8');

function stepAt(yaml: string, name: string): number {
  return yaml.indexOf(`- name: ${name}`);
}

function step(name: string, next: string): string {
  const from = stepAt(agent, name);
  const to = stepAt(agent, next);
  assert.ok(from !== -1 && to > from, `sanity: the steps "${name}" and "${next}" exist in that order`);
  return agent.slice(from, to);
}

const refs = step('Record the refs the agent must not move', 'Implement with Claude Code');
const gate = step('Reject forbidden path changes', 'Resolve the PR URL');

// ---------------------------------------------------------------------------------------
// 1. A push that is not to the agent's own branch
// ---------------------------------------------------------------------------------------

test('the refs are recorded after the working branch exists and before the agent starts', () => {
  const branch = stepAt(agent, 'Create the working branch');
  const record = stepAt(agent, 'Record the refs the agent must not move');
  const claude = stepAt(agent, 'Implement with Claude Code');
  assert.ok(branch !== -1 && branch < record && record < claude);
  assert.ok(refs.includes('id: refs'));
  assert.ok(refs.includes('ls-remote --heads --tags'), 'branches AND tags: a moved release tag is as unreviewed as a moved branch');
  assert.ok(refs.includes(`awk -v r="refs/heads/$BRANCH" '$2 != r'`), "everything except the agent's own branch is in the digest");
  // Step outputs, not files: the agent can write anywhere this job's user can.
  assert.ok(refs.includes('echo "base_sha=$BASE_SHA" >> "$GITHUB_OUTPUT"'));
  assert.ok(refs.includes('echo "refs_digest=$DIGEST" >> "$GITHUB_OUTPUT"'));
  assert.ok(!/RUNNER_TEMP/u.test(refs), 'the record must not live in a file the agent could rewrite');
});

test('the gate compares the refs BEFORE "the agent pushed no branch" can end the step', () => {
  assert.ok(gate.includes('REFS_DIGEST: ${{ steps.refs.outputs.refs_digest }}'));
  assert.ok(gate.includes('BASE_SHA_BEFORE: ${{ steps.refs.outputs.base_sha }}'));
  const compare = gate.indexOf('"$BASE_NOW" != "$BASE_SHA_BEFORE"');
  const digest = gate.indexOf('"$DIGEST_NOW" != "$REFS_DIGEST"');
  const noBranch = gate.indexOf('echo "agent pushed no branch');
  assert.ok(compare !== -1 && digest !== -1 && noBranch !== -1);
  assert.ok(compare < noBranch && digest < noBranch, 'a push straight to the base branch is exactly the run that pushes no agent branch');
  // ...and that early exit is not a pass when a ref moved.
  const early = gate.slice(noBranch, gate.indexOf('exit 0', noBranch));
  assert.ok(early.includes('[ -z "$TAMPER" ] || exit 1'), 'no agent branch AND a moved ref must fail');
  // The path check passing must not hide it either: the last line of the step.
  assert.match(gate.trimEnd(), /\[ -z "\$TAMPER" \] \|\| exit 1$/u);
});

test('a run that stopped before the agent has nothing to compare, and says nothing about refs', () => {
  // The gate runs under `always()`: after a refused approval the refs step never ran, its
  // outputs are empty, and comparing "" with a digest would fail every refused run twice.
  assert.ok(gate.includes('if [ -n "${REFS_DIGEST:-}" ]; then'));
});

test('the report tells the operator a ref moved, in the comment they read', () => {
  const report = agent.slice(stepAt(agent, 'Post the run report'));
  assert.ok(gate.includes('echo "ref_tamper=$TAMPER" >> "$GITHUB_OUTPUT"'));
  assert.ok(report.includes('REF_TAMPER: ${{ steps.gate.outputs.ref_tamper }}'));
  assert.ok(report.includes('The base branch moved during this run'));
  // After the machine-readable line, never before it: the bot reads the FIRST marker.
  assert.ok(report.indexOf("'<!-- agent-report:v1 %s -->") < report.indexOf('"$WARN"'));
});

// ---------------------------------------------------------------------------------------
// 3. The job's token never meets the agent's checkout
// ---------------------------------------------------------------------------------------

test("the gate runs git in a fresh repository, not in the agent's working tree", () => {
  const fresh = gate.indexOf('cd "$(mktemp -d)"');
  const init = gate.indexOf('git init --quiet');
  const firstAuthed = gate.indexOf('http.extraheader=$AUTH');
  assert.ok(fresh !== -1 && init > fresh, 'a new empty directory, then a new repository in it');
  assert.ok(init < firstAuthed, 'before the first command that carries the token');
  assert.ok(!gate.includes('git remote set-url'), "nothing is configured in the agent's checkout any more");
  assert.ok(!/\borigin\b/u.test(gate.replace(/#.*$/gmu, '')), 'and no remote of that checkout is named: the URL is spelled out');
  assert.match(gate, /^\s+GIT_CONFIG_GLOBAL: \/dev\/null$/mu, "the agent could have written this user's ~/.gitconfig");
  assert.match(gate, /^\s+GIT_CONFIG_NOSYSTEM: "1"$/mu);
});

// ---------------------------------------------------------------------------------------
// 2. The path listing the pattern reads
// ---------------------------------------------------------------------------------------

test('every path gate lists NUL-separated with renames off, and matches from a file', () => {
  for (const path of WORKFLOWS) {
    const yaml = readFileSync(path, 'utf8');
    const listings = [...yaml.matchAll(/git diff [^\n]*--name-only[^\n]*/gu)].map((m) => m[0]);
    assert.ok(listings.length > 0, `${path}: sanity, it lists changed paths`);
    for (const line of listings) {
      assert.ok(line.includes('--no-renames --name-only -z'), `${path}: ${line}`);
      assert.match(line, /> \S+\.z"?$/u, `${path}: the listing goes to a file, so no writer can be killed by grep -q under pipefail`);
    }
    assert.ok(!yaml.includes('"$CHANGED"') && !yaml.includes('"$CARRIED"'), `${path}: a shell variable cannot hold NUL`);
    for (const m of yaml.matchAll(/grep -[A-Za-z]*q[A-Za-z]* '[^']*' "?\S*\.z"?/gu)) {
      assert.match(m[0], /^grep -zEq /u, `${path}: ${m[0]}`);
    }
  }
});

/** The pattern the post-hoc gate matches with, exactly as the workflow spells it. */
function gatePattern(): string {
  const m = /grep -zEq '([^']+)' changed\.z/u.exec(gate);
  assert.ok(m?.[1] !== undefined, 'sanity: the gate still greps changed.z');
  return m[1];
}

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

/**
 * The gate's own two commands, run by bash against `base...work` in `repo`: 0 when a forbidden
 * path is found. The listing command is checked against the workflow text above, so this is the
 * same pipeline rather than a copy that could drift.
 */
function gateFinds(repo: string): boolean {
  const script = `set -euo pipefail\ngit diff --no-renames --name-only -z base...work > changed.z\ngrep -zEq "$PATTERN" changed.z`;
  const r = spawnSync('bash', ['-c', script], { cwd: repo, encoding: 'utf8', env: { ...process.env, PATTERN: gatePattern() } });
  assert.ok(r.status === 0 || r.status === 1, `the gate pipeline itself failed (${String(r.status)}): ${r.stderr}`);
  return r.status === 0;
}

function repoWith(change: (root: string) => void): string {
  const root = mkdtempSync(join(tmpdir(), 'gw-gate-'));
  git(root, 'init', '--quiet', '--initial-branch=base');
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'name: CI\non: pull_request\njobs: {}\n');
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  git(root, 'add', '-A');
  git(root, 'commit', '--quiet', '-m', 'base');
  git(root, 'checkout', '--quiet', '-b', 'work');
  change(root);
  git(root, 'add', '-A');
  git(root, 'commit', '--quiet', '-m', 'work');
  return root;
}

// Needs GNU grep (-z) and bash, which the Linux runner and every agent run have. On Windows
// `bash` on PATH may be WSL's, in another filesystem; CI is where this one counts.
const RUNNABLE = process.platform !== 'win32';

test('RUN: the gate sees a workflow moved OUT of .github by a rename', { skip: !RUNNABLE }, () => {
  const root = repoWith((r) => renameSync(join(r, '.github', 'workflows', 'ci.yml'), join(r, 'ci-disabled.yml')));
  try {
    assert.equal(gateFinds(root), true, 'the old path is under .github/, and --no-renames lists it as a deletion');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RUN: the gate sees a workflow whose name git would quote', { skip: !RUNNABLE }, () => {
  const root = repoWith((r) => writeFileSync(join(r, '.github', 'workflows', '\u00e9.yml'), 'on: push\njobs: {}\n'));
  try {
    assert.equal(gateFinds(root), true, 'with -z the path is not quoted, so ^\\.github/ still anchors');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RUN: the gate still passes an ordinary source change', { skip: !RUNNABLE }, () => {
  const root = repoWith((r) => writeFileSync(join(r, 'src', 'a.ts'), 'export const a = 2;\n'));
  try {
    assert.equal(gateFinds(root), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
