import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { BUILD_MODELS, BUILD_MODEL_IDS, DEFAULT_BUILD_MODEL, buildModelId, buildModelLabel, parseBuildModel, storedBuildModel } from '#core/models';

test('a build with no choice runs on Sonnet 5.6', () => {
  assert.equal(DEFAULT_BUILD_MODEL, 'sonnet');
  assert.equal(buildModelId(DEFAULT_BUILD_MODEL), 'claude-sonnet-5-6');
  assert.equal(storedBuildModel(null), DEFAULT_BUILD_MODEL, 'a row filed before models could be chosen');
  assert.equal(storedBuildModel('retired-family'), DEFAULT_BUILD_MODEL);
});

test('every family has its own id, and Haiku says what it costs you', () => {
  assert.equal(new Set(BUILD_MODEL_IDS).size, BUILD_MODELS.length);
  assert.match(buildModelLabel('haiku'), /may fail/u);
});

test('only a listed family parses: not an id, not another case, not a prototype key', () => {
  assert.equal(parseBuildModel('opus'), 'opus');
  for (const bad of ['', 'Opus', 'claude-opus-5-6', 'opus ', 'constructor']) assert.equal(parseBuildModel(bad), null, bad);
});
