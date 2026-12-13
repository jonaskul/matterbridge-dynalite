/**
 * The platform inside a real (not started) matter.js server, against a gateway
 * faked on localhost: HTTP for reads and commands, a TCP port for the bus.
 */

import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';

import type { MatterbridgeEndpoint, PlatformConfig } from 'matterbridge';
import {
  addMatterbridge,
  createServerNode,
  createTestEnvironment,
  destroyTestEnvironment,
  flushServerNode,
  getMatterbridge,
  log,
  setupTest,
} from 'matterbridge/test-utils/vitest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import initializePlugin from '../src/module.js';
import { PASSWORD_KEPT } from '../src/config.js';
import { type DynalitePlatform, levelToPercent, percentToLevel, uniqueName } from '../src/platform.js';

const bytes = (h: string) => Buffer.from(h.replace(/\s+/g, ''), 'hex');

let httpServer: http.Server;
let dynetServer: net.Server;
let busSocket: net.Socket | undefined;
const commands: string[] = [];
const reads: string[] = [];
/** The gateway refusing commands (HTTP 500), as when its web server is busy or its password is wrong. */
let refuseCommands = false;
let platform: DynalitePlatform;

function until(cond: () => boolean, ms = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => (cond() ? resolve() : Date.now() - start > ms ? reject(new Error('never happened')) : setTimeout(tick, 20));
    tick();
  });
}

function endpoint(id: string): MatterbridgeEndpoint {
  const found = platform.getDevices().find((d) => d.uniqueId === id || d.serialNumber === id || d.id === id);
  if (!found) throw new Error(`no endpoint ${id}: ${platform.getDevices().map((d) => d.serialNumber).join(', ')}`);
  return found;
}

beforeAll(async () => {
  httpServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://gw');
    const q = url.searchParams;
    if (url.pathname === '/SetDyNet.cgi') {
      if (refuseCommands) {
        res.statusCode = 500;
        return res.end();
      }
      commands.push(q.toString());
      return res.end('.');
    }
    reads.push(q.toString());
    if (q.has('tptr')) return res.end('t=21.00');
    if (q.has('tpsp')) return res.end('t=20.00');
    if (q.has('c')) return res.end('l=40');
    return res.end('p=1');
  });
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
  dynetServer = net.createServer((s) => (busSocket = s));
  await new Promise<void>((r) => dynetServer.listen(0, '127.0.0.1', r));

  await setupTest('DynalitePlatform', false);
  await createTestEnvironment();
  await createServerNode(5591);

  const config = {
    name: 'matterbridge-dynalite',
    type: 'DynamicPlatform',
    version: '0.1.0',
    debug: false,
    unregisterOnShutdown: false,
    gateways: [
      {
        name: 'Home',
        host: `127.0.0.1:${(httpServer.address() as AddressInfo).port}`,
        username: 'admin',
        password: 'hemmelig',
        dynetPort: (dynetServer.address() as AddressInfo).port,
        areas: [
          { area: 9, name: 'Stairs', type: 'light', channels: [{ channel: 1 }] },
          { area: 18, name: 'Bedroom', type: 'thermostat' },
        ],
      },
    ],
  } as unknown as PlatformConfig;
  platform = initializePlugin(getMatterbridge(), log, config);
  addMatterbridge(platform);
  await platform.onStart('test');
  await platform.onConfigure();
}, 30_000);

afterAll(async () => {
  await platform?.onShutdown('test');
  busSocket?.destroy();
  await new Promise((r) => dynetServer.close(r));
  httpServer.closeAllConnections();
  await new Promise((r) => httpServer.close(r));
  await flushServerNode();
  await destroyTestEnvironment();
}, 30_000);

describe('the platform', () => {
  it('shows a channel as a dimmable light and an area as a thermostat, read from the gateway', async () => {
    const light = endpoint('dynalite-home-a9-c1');
    const room = endpoint('dynalite-home-a18');
    // On/off is set before the level: wait for the level, not for the light to be on.
    await until(() => light.getAttribute('levelControl', 'currentLevel') === percentToLevel(40));
    expect(light.getAttribute('onOff', 'onOff')).toBe(true);
    await until(() => room.getAttribute('thermostat', 'localTemperature') === 2100);
    expect(room.getAttribute('thermostat', 'occupiedHeatingSetpoint')).toBe(2000);
  });

  it('follows the bus as it happens', async () => {
    await until(() => busSocket !== undefined);
    busSocket!.write(bytes('ac 03 57 c3 00 46 00 12 ff 0c 17 27 00 00 ff 6a')); // area 18: 23.39 °C
    const room = endpoint('dynalite-home-a18');
    await until(() => room.getAttribute('thermostat', 'localTemperature') === 2339);

    busSocket!.write(bytes('ac 04 10 c3 00 46 00 09 ff 02 00 01 be 00 00 00 c8 00 cd 5a')); // area 9 ch 1 → 75 %
    const light = endpoint('dynalite-home-a9-c1');
    await until(() => light.getAttribute('levelControl', 'currentLevel') === percentToLevel(75));
  });

  it('sends a command from Matter to the gateway', async () => {
    const light = endpoint('dynalite-home-a9-c1');
    await light.executeCommandHandler('moveToLevelWithOnOff', { level: 127, transitionTime: 10, optionsMask: {}, optionsOverride: {} } as never, 'levelControl' as never, {} as never, light as never);
    await light.executeCommandHandler('off', {} as never, 'onOff' as never, {} as never, light as never);
    expect(commands).toEqual(['a=9&c=1&l=50&f=1000&j=255', 'a=9&c=1&l=0&f=2000&j=255']);
  });

  it('tells Matter when the gateway does not take a command, and reads the light back', async () => {
    const light = endpoint('dynalite-home-a9-c1');
    reads.length = 0;
    refuseCommands = true;
    try {
      await expect(light.executeCommandHandler('on', {} as never, 'onOff' as never, {} as never, light as never)).rejects.toThrow(/HTTP 500/);
    } finally {
      refuseCommands = false;
    }
    await until(() => reads.includes('a=9&c=1&j=255'), 4000);
  });
});

describe("the plugin's own page", () => {
  it('reads the gateways, and what the bus has told of', async () => {
    const config = (await platform.onFetch('GET', 'config')) as { gateways: Array<{ name: string }>; problems: string[] };
    expect(config.gateways.map((g) => g.name)).toEqual(['Home']);
    expect(config.problems).toEqual([]);
    const seen = (await platform.onFetch('GET', 'seen')) as Array<{ gateway: string; live: string; areas: Array<{ area: number }> }>;
    expect(seen[0]).toMatchObject({ gateway: 'Home', live: 'connected' });
    expect(seen[0].areas.map((a) => a.area)).toEqual(expect.arrayContaining([9, 18]));
  });

  it('saves new gateways, to apply at the next start', async () => {
    // Matterbridge writes the file and tells the frontend a restart is due: here, only that it is asked to.
    const save = vi.spyOn(platform, 'saveConfig').mockImplementation(() => undefined);
    const restart = vi.spyOn(platform, 'wssSendRestartRequired').mockImplementation(() => undefined);
    const gateways = [{ name: 'Home', host: '10.0.0.5', areas: [{ area: 3, name: 'Kontor', type: 'light' }] }];
    const r = (await platform.onFetch('PUT', 'config', undefined, { gateways })) as { saved: boolean; problems: string[] };
    expect(r).toEqual({ saved: true, problems: [] });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: 'matterbridge-dynalite', gateways }));
    expect(restart).toHaveBeenCalled();
    expect((await platform.onFetch('PUT', 'config', undefined, {})) as object).toEqual({ saved: false, problems: ['No gateways sent.'] });
    save.mockRestore();
    restart.mockRestore();
  });

  it('never gives out the gateway password, and keeps it when sent back as it was given', async () => {
    const config = (await platform.onFetch('GET', 'config')) as { gateways: Array<{ password?: string }> };
    expect(config.gateways[0].password).toBe(PASSWORD_KEPT);
    expect(JSON.stringify(config)).not.toContain('hemmelig');

    const save = vi.spyOn(platform, 'saveConfig').mockImplementation(() => undefined);
    const restart = vi.spyOn(platform, 'wssSendRestartRequired').mockImplementation(() => undefined);
    const sent = (password: string) => [{ ...config.gateways[0], password }];
    await platform.onFetch('PUT', 'config', undefined, { gateways: sent(PASSWORD_KEPT) });
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ gateways: [expect.objectContaining({ password: 'hemmelig' })] }));
    await platform.onFetch('PUT', 'config', undefined, { gateways: sent('nytt') });
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ gateways: [expect.objectContaining({ password: 'nytt' })] }));
    save.mockRestore();
    restart.mockRestore();
  });

  it('knows nothing else', async () => {
    expect(await platform.onFetch('GET', 'nothing')).toBeUndefined();
    expect(await platform.onFetch('POST', 'test', undefined, {})).toEqual({ http: { ok: false, message: 'No address.' } });
  });
});

describe('levels', () => {
  it('go between Matter (1–254) and percent', () => {
    expect(percentToLevel(100)).toBe(254);
    expect(percentToLevel(0)).toBe(1);
    expect(levelToPercent(254)).toBe(100);
    expect(levelToPercent(127)).toBe(50);
  });
});

describe('names', () => {
  it('tell apart a light and a thermostat called after the same room', () => {
    const taken = new Set<string>();
    const d = (kind: 'onoff' | 'thermostat') => ({ id: kind, kind, name: 'Kontor', area: 3 }) as never;
    expect(uniqueName(d('onoff'), taken)).toBe('Kontor');
    expect(uniqueName(d('thermostat'), taken)).toBe('Kontor thermostat');
    expect(uniqueName(d('thermostat'), taken)).toBe('Kontor 2');
  });
});
