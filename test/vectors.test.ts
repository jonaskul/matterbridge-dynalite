/**
 * The shared DyNet test vectors of dynet-py (the Python decoder of DynaDash and
 * dynet-watch), taken at a tag by scripts/update-vectors.sh: packets read off
 * real buses, and what dynet.py makes of them. Where this decoder reads a packet
 * at all, it must read it the same; what it does not read it must leave alone.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { type DynetEvent, DynetStreamDecoder } from '../src/dynet.js';

const dir = new URL('./vectors/', import.meta.url);
const raw = readFileSync(new URL('vectors.json', dir));
const [tag, hash] = readFileSync(new URL('VERSION', dir), 'utf8').trim().split(/\s+/);

interface Vector {
  hex: string;
  note?: string;
  expect: { kind: string; area?: number; channel?: number; [field: string]: unknown };
}
const { version, vectors } = JSON.parse(raw.toString('utf8')) as { version: string; vectors: Vector[] };

/** What makes the plugin show something: these must be read as dynet.py reads them. */
const STATE = new Set(['preset', 'off', 'channel', 'stop', 'temperature', 'setpoint', 'time']);
/** The fields compared, where dynet.py sets them. */
const FIELDS = ['area', 'channel', 'preset', 'level', 'current', 'temperature', 'setpoint', 'clock', 'fade', 'reported'] as const;

function decodeOne(hex: string): DynetEvent {
  const events = new DynetStreamDecoder().feed(Uint8Array.from(hex.split(' '), (b) => parseInt(b, 16)));
  expect(events.map((e) => e.kind)).not.toContain('skipped'); // one whole packet, its checksum holding
  expect(events).toHaveLength(1);
  return events[0];
}

describe(`dynet-py's test vectors (${tag})`, () => {
  it('are the file taken at that tag, not edited by hand', () => {
    expect(createHash('sha256').update(raw).digest('hex')).toBe(hash);
    expect(tag).toBe(`v${version}`);
  });

  const known = vectors.filter((v) => STATE.has(v.expect.kind) || (v.expect.kind === 'request' && v.expect.area !== undefined));
  const others = vectors.filter((v) => !known.includes(v));

  it.each(known.map((v) => [v.expect.text, v] as const))('%s', (_text, v) => {
    const event = decodeOne(v.hex) as unknown as Record<string, unknown>;
    expect(event.kind).toBe(v.expect.kind);
    for (const field of FIELDS) {
      const want = v.expect[field];
      if (want === undefined) {
        if (field === 'reported') expect(event.reported ?? false).toBe(false);
        else if (field !== 'fade') expect(event[field]).toBeUndefined(); // a 0 s fade is left out there, 0 here
        else expect(event.fade ?? 0).toBe(0);
      } else if (typeof want === 'number' && !Number.isInteger(want)) {
        expect(event[field]).toBeCloseTo(want, 4);
      } else {
        expect(event[field]).toEqual(want);
      }
    }
  });

  it('that this decoder does not read are left alone: no light or thermostat changes on them', () => {
    expect(others.length).toBeGreaterThan(0);
    for (const v of others) {
      const event = decodeOne(v.hex);
      expect([v.hex, event.kind]).toEqual([v.hex, expect.not.stringMatching(new RegExp(`^(${[...STATE].join('|')})$`))]);
    }
  });
});
