import fs from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { normalizeModSettings } from '../src/mod/settings';

describe('in-game update check', () => {
  it('asks again after an offline start instead of staying silent for the whole match', () => {
    const attributes: Record<string, string> = {};
    const hud = {
      IsValid: () => true, GetParent: () => null,
      GetAttributeString: (key: string, fallback: string) => attributes[key] ?? fallback,
      SetAttributeString: (key: string, value: string) => { attributes[key] = value; },
    };
    let online = false;
    let onTitle: (panel: object, title: string) => void = () => {};
    const timers = new Map<number, { delay: number; run: () => void }>();
    let nextTimer = 1;
    const elapse = (delay: number) => {
      const due = [...timers].filter(([, timer]) => timer.delay === delay);
      for (const [id, timer] of due) { timers.delete(id); timer.run(); }
    };
    const $ = {
      GetContextPanel: () => hud,
      Schedule: (delay: number, run: () => void) => { timers.set(nextTimer, { delay, run }); return nextTimer++; },
      CancelScheduled: (id: number) => { timers.delete(id); },
      RegisterEventHandler: (_: string, __: object, handler: typeof onTitle) => { onTitle = handler; },
      CreatePanel: () => {
        const panel = {
          style: {}, IsValid: () => true, DeleteAsync: () => {},
          SetURL: (url: string) => {
            if (!online) return;
            const hash = url.split('#')[1];
            if (!hash) { onTitle(panel, 'SBC_READY'); return; }
            const request = JSON.parse(decodeURIComponent(hash)) as { id: number; op: string };
            onTitle(panel, 'SBC:' + JSON.stringify({ id: request.id,
              value: request.op === 'checkUpdate' ? { version: '0.9.6', clientVersion: '6950' } : null }));
          },
        };
        return panel;
      },
    };
    const context = vm.createContext({ $, SbcCore: { modVersion: '0.9.5', catalogClient: '6913' } });
    vm.runInContext(fs.readFileSync('mod/src/sbc_store.js', 'utf8'), context);
    vm.runInContext('SbcStore.load($.GetContextPanel())', context);
    elapse(8);
    expect(vm.runInContext('SbcStore.updateInfo().available', context)).toBe(false);

    online = true;
    elapse(60);
    expect(vm.runInContext('SbcStore.updateInfo().available', context)).toBe(true);
  });
});

describe('a save from an older version', () => {
  it.each([true, false])('is rewritten only by a script that can read it (advice script loaded: %s)', loaded => {
    const saved = { v: 1, t: 5, enabled: false };
    const writes: unknown[] = [];
    let onTitle: (panel: object, title: string) => void = () => {};
    const hud = { GetParent: () => null, GetAttributeString: (_: string, fallback: string) => fallback, SetAttributeString: () => {} };
    const $ = {
      GetContextPanel: () => hud, Schedule: () => 1, CancelScheduled: () => {},
      RegisterEventHandler: (_: string, __: object, handler: typeof onTitle) => { onTitle = handler; },
      CreatePanel: () => {
        const panel = {
          style: {}, IsValid: () => true, DeleteAsync: () => {},
          SetURL: (url: string) => {
            const hash = url.split('#')[1];
            if (!hash) { onTitle(panel, 'SBC_READY'); return; }
            const request = JSON.parse(decodeURIComponent(hash)) as { id: number; op: string; value?: string };
            if (request.op === 'set') writes.push(JSON.parse(request.value!));
            onTitle(panel, 'SBC:' + JSON.stringify({ id: request.id, value: request.op === 'get' ? JSON.stringify(saved) : null }));
          },
        };
        return panel;
      },
    };
    const context = vm.createContext({ $, ...(loaded ? { SbcCore: { normalizeModSettings } } : {}) });
    vm.runInContext(fs.readFileSync('mod/src/sbc_store.js', 'utf8'), context);
    vm.runInContext('SbcStore.load($.GetContextPanel())', context);
    if (loaded) expect(writes).toEqual([expect.objectContaining({ v: 2, recommendItems: false })]);
    else expect(writes).toEqual([]);
  });
});
