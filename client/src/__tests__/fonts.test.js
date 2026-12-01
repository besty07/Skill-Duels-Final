/**
 * The font service honours only one family per stylesheet request, so each needs its own link.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
const requests = [...html.matchAll(/href="(https:\/\/api\.fontshare\.com\/v2\/css\?[^"]+)"/g)].map((m) => m[1]);
const families = requests.map((url) => [...url.matchAll(/f\[\]=([a-z-]+)@/g)].map((m) => m[1]));

describe('web fonts', () => {
  it('asks for exactly one family in each Fontshare request', () => {
    expect(families.length).toBeGreaterThan(0);
    for (const list of families) expect(list).toHaveLength(1);
  });

  it('requests both the display font and the body font', () => {
    expect(families.flat().sort()).toEqual(['clash-display', 'satoshi']);
    expect(requests.find((url) => url.includes('satoshi'))).toContain('satoshi@400,500,700');
    expect(requests.find((url) => url.includes('clash-display'))).toContain('clash-display@500,600');
  });
});
