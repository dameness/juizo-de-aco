// Jogar de verdade (headless) e tirar prints em momentos marcados: o jogador mira no inimigo mais perto e aperta teclas.
// node scripts/critica-play.ts <nome> "<query>" [passos]   passos: "t:acao" separados por espaço, ex.:
//   "3:shot 5:down=KeyW 6:up=KeyW 6.5:click 7:shot near2.5:shot"   (near<d> = quando o inimigo chega a d m)
import { mkdirSync } from 'node:fs';
import { startSession, openGame, waitReady } from './lib/browser.ts';

const [name = 'play', query = 'scene=duel&loadout=duelist&foe=mail&preset=minimo', steps = '4:shot 8:shot'] = process.argv.slice(2);
const vp = /(?:^|&)vp=(\d+)x(\d+)/.exec(query);
mkdirSync('shots/tmp', { recursive: true });
const s = await startSession({ port: 5241 });
try {
  const { page, errors } = await openGame(s, query, vp ? { width: +vp[1], height: +vp[2] } : undefined);
  await waitReady(page, 240_000);
  // mira contínua no inimigo vivo mais perto (o mouse não trava no headless)
  await page.evaluate(() => {
    const J = (window as any).__juizo;
    setInterval(() => {
      const m = J.match, p = m?.player, inp = J.input;
      if (!p || p.dead || (window as any).__noAim) return;
      let best: any = null, bd = 1e9;
      for (const k of m.sim.knights) if (k !== p && !k.dead && !p.isAlly(k)) { const d = Math.hypot(k.pos.x - p.pos.x, k.pos.z - p.pos.z); if (d < bd) { bd = d; best = k; } }
      if (best) { const c = J.gfx.camera.position, ch = best.body?.pos?.[2]; inp.yaw = Math.atan2(best.pos.x - c.x, best.pos.z - c.z); if (ch && !(window as any).__noPitch) inp.pitch = Math.max(-0.6, Math.min(0.6, (ch.y + 0.1 - c.y) / Math.max(1, Math.hypot(best.pos.x - c.x, best.pos.z - c.z)) / 0.8 + 0.12)); (window as any).__near = bd; }
    }, 30);
  });
  const t0 = Date.now();
  let n = 0;
  for (const st of steps.split(/\s+/).filter(Boolean)) {
    const i1 = st.indexOf(':'), when = st.slice(0, i1), act = st.slice(i1 + 1);
    if (when.startsWith('near')) {
      const d = Number(when.slice(4));
      await page.waitForFunction((dd: number) => ((window as any).__near ?? 99) < dd, d, { timeout: 120_000, polling: 50 }).catch(() => console.log('não chegou a', d));
    } else {
      const wait = Number(when) * 1000 - (Date.now() - t0);
      if (wait > 0) await page.waitForTimeout(wait);
    }
    const i2 = act.indexOf('='), a = i2 < 0 ? act : act.slice(0, i2), arg = i2 < 0 ? undefined : act.slice(i2 + 1);
    if (a === 'shot') {
      const f = `shots/tmp/${name}-${++n}.jpg`;
      await page.screenshot({ path: f, type: 'jpeg', quality: 80, timeout: 120_000 });
      const info = await page.evaluate(() => { const J = (window as any).__juizo, p = J.match?.player; return { simT: J.match?.simT?.toFixed(1), near: (window as any).__near?.toFixed(2), hp: p?.hp?.toFixed(0), st: p?.stamina?.toFixed(0), state: p?.state }; });
      console.log(f, JSON.stringify(info));
    } else if (a === 'down') await page.keyboard.down(arg!);
    else if (a === 'up') await page.keyboard.up(arg!);
    else if (a === 'press') await page.keyboard.press(arg!);
    else if (a === 'click') { await page.mouse.move(640, 360); await page.mouse.down({ button: (arg as any) ?? 'left' }); await page.waitForTimeout(80); await page.mouse.up({ button: (arg as any) ?? 'left' }); }
    else if (a === 'mdown') { await page.mouse.move(640, 360); await page.mouse.down({ button: (arg as any) ?? 'left' }); }
    else if (a === 'mup') await page.mouse.up({ button: (arg as any) ?? 'left' });
    else if (a === 'noaim') await page.evaluate(() => { (window as any).__noAim = true; });
    else if (a === 'eval') console.log(await page.evaluate(arg!));
  }
  const bad = errors.filter((e) => !/popErrorScope/.test(e));
  console.log('erros:', bad.length ? bad : 'nenhum');
} finally { await s.close(); }
