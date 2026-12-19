// Quadros de um golpe, tick a tick, para comparar animação/física: node scripts/golpe-quadros.ts <nome> <loadout> [pitch] [moveX] [query extra]
// Sai em shots/golpe/<nome>/q###.jpg e uma folha shots/golpe/<nome>.jpg (ffmpeg).
import { mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { startSession, openGame, waitReady } from './lib/browser.ts';

const [name = 'golpe', loadout = 'brute', pitch = '-0.3', moveX = '-1', extra = ''] = process.argv.slice(2);
const every = Number(process.env.EVERY ?? 4), ticks = Number(process.env.TICKS ?? 64), start = Number(process.env.START ?? 16);
const dir = `shots/golpe/${name}`;
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const s = await startSession({});
try {
  // sem caixas de teste (shot diferente de sandbox) e câmera orbital; 1ª carga só para achar o jogador
  const base = `scene=sandbox&shot=golpe&cam=orbit&loadout=${loadout}&ai=idle&freeze&preset=medio&backend=webgl2`;
  let pos = { x: 0, z: 0, yaw: 0 };
  {
    const { page } = await openGame(s, base, { width: 320, height: 240 });
    await waitReady(page, 240_000);
    pos = await page.evaluate(() => { const p = (window as any).__juizo.match.player; return { x: p.body.pos[0].x, z: p.body.pos[0].z, yaw: p.yaw }; });
    await page.context().close();
  }
  const oy = pos.yaw + Number(process.env.OY ?? 1.25);
  const q = `${base}&oy=${oy}&op=${process.env.OP ?? 0.1}&od=${process.env.OD ?? 3.4}&oh=1.05&ox=${pos.x}&oz=${pos.z}${extra ? '&' + extra : ''}`;
  const { page, errors } = await openGame(s, q, { width: 640, height: 480 });
  await waitReady(page, 240_000);
  const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  let n = 0;
  for (let t = 0; t < ticks; t++) {
    await page.evaluate(([t, pitch, moveX]: number[]) => {
      const j = (window as any).__juizo; const sim = j.sim, me = j.match.player;
      const ins = sim.knights.map((k: any) => ({ moveX: 0, moveZ: 0, yaw: k.yaw, pitch: 0, buttons: 0, lockTarget: -1, slot: -1 }));
      const mi = sim.knights.indexOf(me);
      ins[mi].pitch = pitch; ins[mi].buttons = t < 2 ? 1 : 0; ins[mi].moveX = t < 2 ? moveX : 0;
      sim.step(ins);
    }, [t, Number(pitch), Number(moveX)] as const);
    if (t >= start && (t - start) % every === 0) {
      await frame(); await frame();
      await page.screenshot({ path: `${dir}/q${String(n++).padStart(3, '0')}.jpg`, type: 'jpeg', quality: 80 });
    }
  }
  if (errors.length) console.log('erros:', errors.slice(0, 3).join(' | '));
} finally { await s.close(); }
spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-framerate', '1', '-i', `${dir}/q%03d.jpg`, '-vf', `scale=400:-1,drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.5:x=8:y=8:text='tick %{eif\\:n*${every}+${start}\\:d}',tile=4x3`, '-frames:v', '1', `shots/golpe/${name}.jpg`]);
console.log(`shots/golpe/${name}.jpg`);
