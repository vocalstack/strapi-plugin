// The version the plugin names itself by to VocalStack is the package's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('server/src/lib/version.ts carries the version of package.json', () => {
  const source = readFileSync(new URL('../server/src/lib/version.ts', import.meta.url), 'utf8');
  assert.equal(source.match(/VERSION = '([^']+)'/)?.[1], pkg.version);
});

test('the SDK is pinned to one exact version', () => {
  assert.match(pkg.dependencies['@vocalstack/js-sdk'], /^\d+\.\d+\.\d+$/);
});
