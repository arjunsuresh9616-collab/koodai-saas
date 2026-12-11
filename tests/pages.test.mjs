// Checks that every page's JavaScript is valid, so a typo never reaches the shops.
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const dir = new URL('../web/', import.meta.url);
for (const f of readdirSync(dir).filter(f => f.endsWith('.html') || f.endsWith('.js'))) {
  test(f + ' has valid JavaScript', () => {
    const src = readFileSync(new URL(f, dir), 'utf8');
    const parts = f.endsWith('.js') ? [src] : [...src.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    for (const code of parts) assert.doesNotThrow(() => new vm.Script(code, { filename: f }));
  });
}

test('config.js points at the Koodai SaaS database', () => {
  const c = readFileSync(new URL('config.js', dir), 'utf8');
  assert.match(c, /ffxbbwjgnoxanktxlgzf\.supabase\.co/);
  assert.doesNotMatch(c, /nnbfsrptiqfqaifmvyfh/);
});
