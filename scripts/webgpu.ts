// Confere o jogo em WebGPU sem placa de vídeo (nuvem): compila cada shader, cria os pipelines e valida os comandos.
// uso: node scripts/webgpu.ts [--presets=medio,ultra] [--foto] [--size=640x360] [nome="query"…]
// Sai com erro se algum shader, pipeline ou comando for recusado. Com --foto desenha de verdade, por software (minutos por
// cena), e grava shots/tmp/webgpu-<nome>-<preset>.jpg; sem ela nada é executado, só validado (~1 min por cena).
import { mkdirSync, writeFileSync } from 'node:fs';
import { startSession, waitReady } from './lib/browser.ts';

const args = process.argv.slice(2);
const opt = (k: string, d: string) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const photo = args.includes('--foto'), presets = opt('presets', 'medio,ultra').split(','), [width, height] = opt('size', '640x360').split('x').map(Number);
const named = args.filter((a) => !a.startsWith('--')).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]);
const scenes = named.length ? named : [['menu', 'scene=menu'], ['castelo', 'shot=castelo&seed=2'], ['br', 'scene=br&allbots&seed=3'], ['gore', 'scene=sandbox&shot=gore&foe=gambeson&foe2=mail']];

/** Roda na página antes do jogo: anota o relatório de cada shader e pipeline e troca a tela por uma textura solta (a
 *  apresentação na tela é o que derruba o aparelho por software). */
function hook(execute: boolean) {
  const w = window as any, G = w.__gpu = { shaders: 0, pipes: 0, bad: [] as string[], lost: '', device: null as any, screens: new Map<any, any>() };
  if (!w.GPUDevice) { G.lost = 'o navegador não tem WebGPU'; return; }
  const D = w.GPUDevice.prototype, module = D.createShaderModule;
  D.createShaderModule = function (d: any) {
    G.shaders++;
    const m = module.call(this, d);
    m.getCompilationInfo().then((i: any) => {
      for (const x of i.messages) if (x.type !== 'info') G.bad.push(`shader ${d.label ?? ''}: ${x.message}\n    ${d.code.split('\n')[x.lineNum - 1] ?? ''}`);
    }, () => {});
    return m;
  };
  for (const k of ['createRenderPipeline', 'createRenderPipelineAsync']) {
    const make = D[k];
    D[k] = function (d: any) {
      G.pipes++;
      this.pushErrorScope('validation');
      const r = make.call(this, d);
      this.popErrorScope().then((e: any) => { if (e) G.bad.push(`pipeline ${d.label ?? ''}: ${e.message}`); }, () => {});
      return r;
    };
  }
  if (!execute) w.GPUQueue.prototype.submit = () => {};
  const C = w.GPUCanvasContext.prototype, conf = new Map<any, any>();
  C.configure = function (o: any) { conf.set(this, o); };
  C.unconfigure = function () { conf.delete(this); };
  C.getConfiguration = function () { return conf.get(this) ?? null; };
  C.getCurrentTexture = function () {
    const o = conf.get(this), c = this.canvas;
    let t = G.screens.get(this);
    if (!t || t.width !== c.width || t.height !== c.height) G.screens.set(this, t = o.device.createTexture({ size: [c.width, c.height], format: o.format, usage: 16 | 4 | 1 }));
    return t;
  };
  const A = w.GPUAdapter.prototype, request = A.requestDevice;
  A.requestDevice = async function (d: any) {
    const dev = G.device = await request.call(this, d);
    dev.lost.then((i: any) => { G.lost = `${i.reason} ${i.message}`; });
    dev.addEventListener('uncapturederror', (e: any) => G.bad.push(e.error.message));
    return dev;
  };
}

/** A maior tela como JPEG (data URL). */
async function readScreen() {
  const G = (window as any).__gpu, t = [...G.screens.values()].sort((a: any, b: any) => b.width * b.height - a.width * a.height)[0];
  const W = t.width, H = t.height, row = Math.ceil((W * 4) / 256) * 256, buf = G.device.createBuffer({ size: row * H, usage: 1 | 8 });
  const e = G.device.createCommandEncoder();
  e.copyTextureToBuffer({ texture: t }, { buffer: buf, bytesPerRow: row }, [W, H]);
  G.device.queue.submit([e.finish()]);
  await buf.mapAsync(1);
  const s = new Uint8Array(buf.getMappedRange()), c = document.createElement('canvas'), bgr = t.format.startsWith('bgra');
  c.width = W; c.height = H;
  const g = c.getContext('2d')!, im = g.createImageData(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * row + x * 4;
    im.data.set([s[i + (bgr ? 2 : 0)], s[i + 1], s[i + (bgr ? 0 : 2)], 255], (y * W + x) * 4);
  }
  g.putImageData(im, 0, 0);
  return c.toDataURL('image/jpeg', 0.9);
}

const s = await startSession({ port: 5198, webgpu: true });
let failed = 0;
for (const [name, query] of scenes) for (const preset of presets) {
  const t0 = performance.now(), page = await s.browser.newPage({ viewport: { width, height } });
  await page.addInitScript(hook, photo);
  let note = '';
  try {
    await page.goto(`${s.url}?${query}&preset=${preset}&backend=webgpu&fixo`, { waitUntil: 'load' });
    await waitReady(page, 300_000);
    if (photo) {
      const url = await page.evaluate(readScreen);
      mkdirSync('shots/tmp', { recursive: true });
      writeFileSync(`shots/tmp/webgpu-${name}-${preset}.jpg`, Buffer.from(url.split(',')[1], 'base64'));
      note = `, foto em shots/tmp/webgpu-${name}-${preset}.jpg`;
    }
  } catch (e) { failed++; note = `, FALHOU: ${String(e).slice(0, 300)}`; }
  const r = await page.evaluate(() => { const { shaders, pipes, bad, lost } = (window as any).__gpu; return { shaders, pipes, lost, bad: [...new Set<string>(bad)] }; });
  console.log(`${name}-${preset}: ${r.shaders} shaders, ${r.pipes} pipelines, ${r.bad.length} recusas, ${((performance.now() - t0) / 1000).toFixed(0)} s${note}`);
  if (r.lost) { failed++; console.log('  aparelho perdido:', r.lost); }
  if (r.bad.length) { failed++; for (const b of r.bad.slice(0, 8)) console.log('  ' + b.slice(0, 700)); }
  await page.close();
}
await s.close();
process.exit(failed ? 1 : 0);
