// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULTS } from '../src/config.js';
import { ACTIONS, TRIGGERS, USER_AGENT, VERSION } from '../src/constants.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const index = read('index.js');
const app = read('src/app.js');
const dockerfile = read('Dockerfile');

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) yield* texts(item, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

test('the store basics', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/gladys-isthereanydeal:${manifest.version}`);
  assert.deepEqual(manifest.categories, ['leisure']);
  assert.deepEqual(manifest.transports, ['cloud']);
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    assert.ok(read(`docs/${lang}.md`).length >= 300, `docs/${lang}.md is too short for the store`);
  }
  assert.match(manifest.description.en, /Unofficial/);
  assert.match(manifest.description.fr, /Non officiel/);
});

test('versions: semver, the same four, never pinned; the store fields', () => {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(VERSION, pkg.version);
  assert.ok(
    USER_AGENT.startsWith(`gladys-isthereanydeal/${pkg.version} (+https://github.com/LM1LC3N7/`),
  );
  assert.ok(manifest.name.length <= 30, manifest.name);
  assert.equal(lock.name, pkg.name);
  assert.equal(manifest.gladys_version, '>=5.1.0');
  assert.ok(!('keywords' in manifest) && !('countries' in manifest));
  assert.match(pkg.dependencies['@gladysassistant/integration-sdk'], /^\^0\.16\./);
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
});

test('the docs: never tested with a real key, not affiliated, the terms of the API', () => {
  assert.match(read('docs/fr.md'), /[Jj]amais\s+(été\s+)?testée?\s+avec\s+une\s+vraie\s+clé/);
  for (const file of ['docs/en.md', 'README.md']) {
    assert.match(read(file), /[Nn]ever\s+tested\s+with\s+a\s+real\s+(API\s+)?key/, file);
  }
  for (const file of ['docs/fr.md', 'docs/en.md', 'README.md', 'THIRD_PARTY_NOTICES.md']) {
    const text = read(file);
    assert.match(text, /isthereanydeal\.com/i, file);
    assert.match(text, /affili/i, file);
  }
});

test('every text is in English and French; placeholders too', () => {
  for (const [path, text] of texts(manifest)) {
    for (const lang of ['en', 'fr']) assert.ok(text[lang]?.trim(), `${path} needs ${lang}`);
  }
  for (const field of manifest.config_schema) {
    if ('placeholder' in field) assert.equal(typeof field.placeholder, 'object', field.key);
  }
});

test('the configuration matches the code; the secret has no default', () => {
  const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));
  assert.deepEqual(Object.keys(fields), [
    'intro',
    'api_key',
    'games',
    'country',
    'refresh_minutes',
  ]);
  for (const field of manifest.config_schema) {
    assert.ok(!field.key.startsWith('gladys_'), field.key);
    assert.ok(!(field.type === 'secret' && 'default' in field), field.key);
  }
  assert.equal(fields.api_key.type, 'secret');
  assert.match(fields.api_key.description.en, /Kept by Gladys in its database, never shown again/);
  assert.match(fields.api_key.description.fr, /Gardée par Gladys dans sa base, jamais réaffichée/);
  for (const [key, value] of Object.entries(DEFAULTS)) {
    assert.equal(fields[key].default, value, key);
  }
  for (const link of fields.intro.links) assert.match(link.url, /^https:\/\//);
});

test('every select option follows the rules of the core (labels, unique values)', () => {
  assert.doesNotMatch(JSON.stringify(manifest), /supported_options/);
  const selects = [
    ...manifest.config_schema,
    ...manifest.scene_triggers.flatMap((t) => t.fields ?? []),
  ].filter((f) => Array.isArray(f.options));
  assert.ok(selects.length > 0);
  for (const field of selects) {
    const values = field.options.map((o) => o.value);
    assert.equal(new Set(values).size, values.length, field.key);
    for (const option of field.options) {
      assert.deepEqual(Object.keys(option).sort(), ['label', 'value']);
      assert.equal(typeof option.value, 'string');
      for (const text of Object.values(option.label)) {
        assert.equal(typeof text, 'string');
        assert.equal(text, text.trim());
        assert.ok(text.length > 0);
      }
    }
  }
});

test('the scene trigger of the manifest is the event of the code', () => {
  assert.deepEqual(
    manifest.scene_triggers.map((t) => t.key),
    Object.values(TRIGGERS),
  );
  const [trigger] = manifest.scene_triggers;
  const published = /publishSceneEvent\(TRIGGERS\.PRICE_DROP, \{([\s\S]*?)\}\);/.exec(app)[1];
  const keys = [...published.matchAll(/^\s+([a-z_]+)[:,]/gm)].map((m) => m[1]);
  const declared = new Set([
    ...trigger.fields.map((f) => f.key),
    ...trigger.variables.map((v) => v.key),
  ]);
  assert.deepEqual([...declared].sort(), [...keys].sort());
  assert.ok(keys.length <= 30);
  assert.ok(trigger.fields.every((f) => f.type !== 'boolean' && !f.required));
});

test('the actions of the manifest are the handlers of the code', () => {
  assert.deepEqual(
    manifest.actions.map((a) => a.key),
    Object.values(ACTIONS),
  );
  assert.ok(index.includes('onAction(ACTIONS.TEST'));
  assert.ok(index.includes('onScanRequest('));
  assert.ok(index.includes("on('connected'"));
});

test('the licenses ship in the image; no name in LICENSE', () => {
  assert.match(dockerfile, /COPY LICENSE THIRD_PARTY_NOTICES\.md/);
  const license = read('LICENSE');
  assert.match(license, /Apache License\s+Version 2\.0/);
  assert.match(license, /Copyright \[yyyy\] \[name of copyright owner\]/);
});
