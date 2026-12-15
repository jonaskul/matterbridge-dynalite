import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type DeviceSink, GatewayBridge, type GatewayApi } from '../src/bridge.js';
import { readConfig } from '../src/config.js';
import { decode, dynet2Packet } from '../src/dynet.js';

const bytes = (h: string) => Uint8Array.from(h.trim().split(/\s+/), (b) => parseInt(b, 16));

function setup(dynetPort = 0) {
  const { gateways } = readConfig({
    gateways: [
      {
        name: 'Home',
        host: 'gw',
        dynetPort,
        areas: [
          { area: 9, name: 'Stairs', type: 'light', channels: [{ channel: 1 }, { channel: 2, dimmable: false }] },
          { area: 24, name: 'Outside', type: 'light' },
          { area: 18, name: 'Bedroom', type: 'thermostat', minSetpoint: 10, maxSetpoint: 25 },
        ],
      },
    ],
  });
  const calls: string[] = [];
  const api: GatewayApi = {
    getPreset: vi.fn(async () => 1),
    getLevel: vi.fn(async (_a: number, c: number) => (c === 1 ? 40 : 0)),
    getTemperature: vi.fn(async () => 21.3),
    getSetpoint: vi.fn(async () => 20),
    setPreset: vi.fn(async (a, p, f) => void calls.push(`preset ${a} ${p} ${f}`)),
    setLevel: vi.fn(async (a, c, l, f) => void calls.push(`level ${a}/${c} ${l} ${f}`)),
    setSetpoint: vi.fn(async (a, s) => void calls.push(`setpoint ${a} ${s}`)),
  };
  const lights: Array<[string, { on: boolean; level?: number }]> = [];
  const thermostats: Array<[string, { temperature?: number; setpoint?: number }]> = [];
  const sink: DeviceSink = { light: (id, s) => lights.push([id, s]), thermostat: (id, s) => thermostats.push([id, s]) };
  const bridge = new GatewayBridge(gateways[0], api, sink, undefined, { readAfterMs: 100, staggerMs: 0 });
  return { bridge, api, calls, lights, thermostats };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the devices of a gateway', () => {
  it('are a light per channel, an area switched by preset, and a thermostat', () => {
    const { bridge } = setup();
    expect(bridge.devices.map((d) => [d.id, d.kind])).toEqual([
      ['dynalite-home-a9-c1', 'dimmable'],
      ['dynalite-home-a9-c2', 'onoff'],
      ['dynalite-home-a24', 'onoff'],
      ['dynalite-home-a18', 'thermostat'],
    ]);
  });

  it('are read in full', async () => {
    const { bridge, lights, thermostats } = setup();
    await bridge.refreshAll();
    expect(lights).toEqual([
      ['dynalite-home-a9-c1', { on: true, level: 40 }],
      ['dynalite-home-a9-c2', { on: false }],
      ['dynalite-home-a24', { on: true }],
    ]);
    expect(thermostats).toEqual([['dynalite-home-a18', { temperature: 21.3, setpoint: 20 }]]);
  });

  it('say why when areas do not answer, and what the address may have wrong', async () => {
    const { gateways } = readConfig({ gateways: [{ name: 'Home', host: 'gw:50000', areas: [{ area: 9 }] }] });
    const warnings: string[] = [];
    const failing = { getPreset: async () => Promise.reject(new Error('timed out')) } as unknown as GatewayApi;
    const log = { info: () => undefined, debug: () => undefined, warn: (m: string) => void warnings.push(m) };
    await new GatewayBridge(gateways[0], failing, { light: () => undefined, thermostat: () => undefined }, log, { readAfterMs: 0, staggerMs: 0 }).refreshAll();
    expect(warnings).toEqual([expect.stringMatching(/1 of 1 areas did not answer \(timed out\)\. Is 50000 the gateway's web server\?/)]);
  });

  it('stop asking a gateway that does not answer, until the next reading', async () => {
    const areas = [1, 2, 3, 4, 5, 6].map((area) => ({ area }));
    const { gateways } = readConfig({ gateways: [{ name: 'Home', host: 'gw', areas }] });
    const warnings: string[] = [];
    const getPreset = vi.fn(async () => Promise.reject(new Error('timed out')));
    const log = { info: () => undefined, debug: () => undefined, warn: (m: string) => void warnings.push(m) };
    const bridge = new GatewayBridge(gateways[0], { getPreset } as unknown as GatewayApi, { light: () => undefined, thermostat: () => undefined }, log, { readAfterMs: 0, staggerMs: 0 });
    await bridge.refreshAll();
    expect(getPreset).toHaveBeenCalledTimes(3);
    expect(warnings).toEqual([expect.stringMatching(/3 of 6 areas did not answer \(timed out\)\. After 3 in a row, the other 3 are left to the next reading\./)]);
  });

  it('are not read twice over when a reading is still going', async () => {
    const { bridge, api } = setup();
    let answer: (p: number) => void = () => undefined;
    vi.mocked(api.getLevel).mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const first = bridge.refreshAll();
    await bridge.refreshAll(); // left out: the first is waiting on the gateway
    answer(40);
    await first;
    expect(api.getLevel).toHaveBeenCalledTimes(2); // area 9's two channels, once each
  });
});

describe('the bus', () => {
  it('shows a thermostat as it reports, by what byte 9 says the value is', () => {
    const { bridge, thermostats } = setup();
    bridge.handleEvent(decode(bytes('ac 03 57 c3 00 46 00 12 ff 0c 17 27 00 00 ff 6a'))); // 23.39 °C
    bridge.handleEvent(decode(bytes('ac 03 56 c3 00 46 00 12 ff 0d 15 32 00 00 0b 6d'.replace('0b 6d', checksumOf('ac 03 56 c3 00 46 00 12 ff 0d 15 32 00 00')))));
    expect(thermostats).toEqual([
      ['dynalite-home-a18', { temperature: 23.39 }],
      ['dynalite-home-a18', { setpoint: 21.5 }],
    ]);
  });

  it('switches an area light by its preset', () => {
    const { bridge, lights } = setup();
    bridge.handleEvent({ kind: 'preset', area: 24, preset: 4, packet: new Uint8Array() });
    bridge.handleEvent({ kind: 'preset', area: 24, preset: 5, packet: new Uint8Array() });
    expect(lights).toEqual([
      ['dynalite-home-a24', { on: false }],
      ['dynalite-home-a24', { on: true }],
    ]);
  });

  it('shows a level at once, where it is going, without reading it back', async () => {
    const { bridge, api, lights } = setup();
    bridge.handleEvent(decode(bytes('ac 04 10 c3 00 46 00 09 ff 02 00 01 4c 00 00 00 c8 00 21 e8'))); // ch 1 → 30 % over 2 s
    expect(lights).toEqual([['dynalite-home-a9-c1', { on: true, level: 30 }]]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.getLevel).not.toHaveBeenCalled();
  });

  it('reads the level back when a held button is let go, rather than switching off', async () => {
    const { bridge, api, lights } = setup();
    bridge.handleEvent(decode(dynet2Packet([0xac, 0x04, 0x10, 0xc3, 0x00, 0x24, 0x00, 0x09, 0xff, 0x02, 0x00, 0x01, 0xfe, 0x00, 0x00, 0x00, 0xc8, 0x00]))); // ch 1 → 100 % over 2 s
    bridge.handleEvent(decode(dynet2Packet([0xac, 0x04, 0x10, 0xc3, 0x00, 0x24, 0x00, 0x09, 0xff, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]))); // let go: the fade stopped
    await vi.advanceTimersByTimeAsync(1_000);
    expect(lights).toEqual([
      ['dynalite-home-a9-c1', { on: true, level: 100 }],
      ['dynalite-home-a9-c1', { on: true, level: 40 }], // where it stopped, as read back
      ['dynalite-home-a9-c2', { on: false }], // the area's other channel, read with it
    ]);
    expect(api.getLevel).toHaveBeenCalled();
  });

  it('takes from an answer given mid-fade where the channel is going', () => {
    const { bridge, lights } = setup();
    // Seen on 12D, asked 50 ms into a fade from 4.7 % to 9.8 %: now 0C at 14, going to 19 at 15.
    bridge.handleEvent(decode(dynet2Packet([0xac, 0x04, 0x23, 0xc3, 0x00, 0x46, 0x00, 0x09, 0xff, 0x00, 0x00, 0x01, 0x00, 0x00, 0x0c, 0x19, 0x00, 0x00])));
    expect(lights).toEqual([['dynalite-home-a9-c1', { on: true, level: 10 }]]);
  });

  it('takes an answer as it is, without asking again', async () => {
    const { bridge, api, lights } = setup();
    bridge.handleEvent(decode(bytes('ac 04 23 c3 00 46 00 09 ff 00 00 01 00 00 4c 4c 00 00 fb 7d'))); // ch 1 at 30 %
    bridge.handleEvent(decode(bytes('ac 04 23 c3 00 46 00 09 ff 02 00 01 00 00 00 01 00 00 fc e8'))); // is at preset 1
    await vi.advanceTimersByTimeAsync(10_000);
    expect(lights).toEqual([['dynalite-home-a9-c1', { on: true, level: 30 }]]);
    expect(api.getLevel).not.toHaveBeenCalled();
  });

  it('reads the channels after a preset changes the area', async () => {
    const { bridge, api } = setup();
    bridge.handleEvent(decode(bytes('ac 03 01 c3 00 46 00 09 ff 00 05 00 00 00 ' + checksumOf('ac 03 01 c3 00 46 00 09 ff 00 05 00 00 00'))));
    await vi.advanceTimersByTimeAsync(200);
    expect(api.getLevel).toHaveBeenCalledTimes(2);
  });

  it('reads the channels after a channel is faded to a preset (0x11)', async () => {
    const { bridge, api, lights } = setup();
    bridge.handleEvent(decode(dynet2Packet([0xac, 0x04, 0x11, 0xc3, 0x00, 0x24, 0x00, 0x09, 0xff, 0x00, 0x00, 0x01, 0x00, 0x04, 0x00, 0x00, 0xc8, 0x00]))); // ch 1 → preset 4 over 2 s
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.getLevel).not.toHaveBeenCalled(); // not before the fade is done
    await vi.advanceTimersByTimeAsync(2_000);
    expect(api.getLevel).toHaveBeenCalledTimes(2);
    expect(lights[0]).toEqual(['dynalite-home-a9-c1', { on: true, level: 40 }]);
  });

  it('leaves alone an area it does not show', () => {
    const { bridge, lights, thermostats } = setup();
    bridge.handleEvent({ kind: 'preset', area: 99, preset: 1, packet: new Uint8Array() });
    bridge.handleEvent({ kind: 'temperature', area: 99, temperature: 5, packet: new Uint8Array() });
    expect(lights).toEqual([]);
    expect(thermostats).toEqual([]);
  });
});

describe('commands', () => {
  it('switch a channel back on at the level it had', async () => {
    const { bridge, calls } = setup();
    await bridge.refreshAll(); // channel 1 at 40 %
    await bridge.lightOff('dynalite-home-a9-c1');
    await bridge.lightOn('dynalite-home-a9-c1');
    await bridge.lightLevel('dynalite-home-a9-c1', 75, 500);
    await bridge.lightOn('dynalite-home-a9-c2'); // a relay: full
    expect(calls).toEqual(['level 9/1 0 2000', 'level 9/1 40 2000', 'level 9/1 75 500', 'level 9/2 100 2000']);
  });

  it('switch an area by its presets', async () => {
    const { bridge, calls } = setup();
    await bridge.lightOn('dynalite-home-a24');
    await bridge.lightOff('dynalite-home-a24', 0);
    expect(calls).toEqual(['preset 24 1 2000', 'preset 24 4 0']);
  });

  it('read back without the bus to tell, once the fade is done', async () => {
    const { bridge, api } = setup();
    await bridge.lightLevel('dynalite-home-a9-c1', 50, 1000);
    await vi.advanceTimersByTimeAsync(1200);
    expect(api.getLevel).toHaveBeenCalled();
  });

  it('keep a setpoint within the thermostat and in half degrees', async () => {
    const { bridge, calls } = setup();
    expect(await bridge.setSetpoint('dynalite-home-a18', 21.3)).toBe(21.5);
    expect(await bridge.setSetpoint('dynalite-home-a18', 40)).toBe(25);
    expect(calls).toEqual(['setpoint 18 21.5', 'setpoint 18 25']);
    await expect(bridge.setSetpoint('dynalite-home-a9-c1', 20)).rejects.toThrow();
  });
});

/** The checksum bytes for a DyNet2 body, as hex. */
function checksumOf(body: string): string {
  const b = bytes(body);
  let s1 = 0;
  let s2 = 0;
  for (const x of b) {
    s1 = (s1 + x) & 0xff;
    s2 = (s2 + s1) & 0xff;
  }
  return [s2, s1].map((n) => n.toString(16).padStart(2, '0')).join(' ');
}

describe('what the bus has said', () => {
  it('is kept per area, set up here or not, to offer what to add', () => {
    const { bridge } = setup();
    bridge.handleEvent(decode(bytes('ac 04 10 c3 00 46 00 15 ff 02 00 03 be 00 00 00 c8 00 5f 68'))); // area 21 ch 3
    bridge.handleEvent(decode(bytes('ac 03 57 c3 00 46 00 12 ff 0c 17 27 00 00 ff 6a'))); // area 18: 23.39 °C
    bridge.handleEvent(decode(bytes('ac 03 01 c3 00 46 00 18 ff 00 05 00 00 c8 f0 9d'))); // area 24: preset 5
    const seen = bridge.seenAreas();
    expect(seen.map((s) => s.area)).toEqual([18, 21, 24]);
    expect(seen[0]).toMatchObject({ area: 18, thermostat: true, temperature: 23.39, configured: 'thermostat' });
    expect(seen[1]).toMatchObject({ area: 21, channels: [3], thermostat: false });
    expect(seen[1]).not.toHaveProperty('configured');
    expect(seen[2]).toMatchObject({ area: 24, presets: [5], configured: 'light' });
  });
});

describe('an area the bus told only presets of', () => {
  it('is asked of the gateway once: a temperature makes it a thermostat', async () => {
    const { bridge, api } = setup();
    vi.mocked(api.getTemperature).mockImplementation(async (area: number) => (area === 15 ? 23.1 : undefined));
    bridge.handleEvent(decode(dynet2Packet([0xac, 0x03, 0x01, 0xc3, 0x00, 0x46, 0x00, 0x0f, 0xff, 0x00, 0x01, 0x00, 0x00, 0x00]))); // area 15: preset 1
    bridge.handleEvent(decode(dynet2Packet([0xac, 0x03, 0x01, 0xc3, 0x00, 0x46, 0x00, 0x1e, 0xff, 0x00, 0x05, 0x00, 0x00, 0x00]))); // area 30: preset 5
    expect(bridge.seenAreas().filter((s) => s.area !== 24).map((s) => [s.area, s.thermostat, s.checked])).toEqual([[15, false, false], [30, false, false]]);
    await bridge.identify();
    await bridge.identify(); // asked once only
    expect(bridge.seenAreas().map((s) => [s.area, s.thermostat, s.checked, s.temperature])).toEqual([[15, true, true, 23.1], [30, false, true, undefined]]);
    expect(api.getTemperature).toHaveBeenCalledTimes(2);
  });
});

