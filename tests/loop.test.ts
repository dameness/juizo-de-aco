// Loop de passo fixo (src/core/loop.ts): o tempo entre quadros nunca anda para trás.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FixedLoop } from '../src/core/loop.ts';

describe('FixedLoop', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('primeiro quadro marcado antes do start (página travada na carga): tempo zero, e o seguinte conta do start', () => {
    const queue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => queue.push(f));
    const dts: number[] = [], raws: number[] = [];
    let steps = 0;
    const loop = new FixedLoop(() => { steps++; }, (_alpha, dt, raw) => { dts.push(dt); raws.push(raw); });
    loop.start();
    const t0 = performance.now(), frame = (at: number) => queue.shift()!(at);
    frame(t0 - 19_000);
    expect(dts).toEqual([0]);
    frame(t0 + 34);
    expect(raws[1]).toBeGreaterThan(30);
    expect(raws[1]).toBeLessThan(200);
    expect(steps).toBeGreaterThanOrEqual(1); // a sim não ficou devendo tempo
    loop.stop();
  });
});
