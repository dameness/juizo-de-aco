// O que um jogador novo vê, num roteiro no navegador: registra textos e estados e tira prints em shots/tmp/playtest-*.png.
// node scripts/playtest.ts <caso> [LxA] [porta]     casos: licao, bandagem, morte, menu, aparo, pausa   (padrão 1280x720)
//   licao: lição 1 com corte sem tecla, toque em A/D e tecla segurada · bandagem: início, golpe que interrompe, B no meio
//   de um golpe, painel de teclas perto e longe do inimigo · morte: tela de fim · menu: Duelo, fichas das classes (números e losangos), Times, Controles
//   aparo: painel de teclas e o aviso de aparo em cada estado · pausa: a tela de pausa e os botões de gráficos
import { mkdirSync } from 'node:fs';
import { startSession, openGame, waitReady } from './lib/browser.ts';

const [which = 'licao', size = '1280x720', port = '5431'] = process.argv.slice(2);
const [width, height] = size.split('x').map(Number);
const GFX = 'preset=minimo&fixo&backend=webgl2';
mkdirSync('shots/tmp', { recursive: true });
const s = await startSession({ port: Number(port) });
const log = (...a: unknown[]) => console.log(`[${which}]`, ...a);
type Page = import('playwright').Page;

/** O mouse não trava no headless: gira a mira para o adversário a cada 30 ms e guarda a distância em __d. */
const aim = (page: Page) => page.evaluate(() => {
  const w = window as any, J = w.__juizo;
  setInterval(() => {
    const m = J.match, p = m?.player, f = m?.sim.knights.find((k: any) => k !== p);
    if (!p || p.dead || !f || !J.input) return;
    const c = J.gfx.camera.position;
    // travado, a altura da mira é a do jogo (forçá-la aqui escondeu um defeito); só o empurrão do mouse do headless sai
    if (m.lockTarget < 0) { J.input.yaw = Math.atan2(f.pos.x - c.x, f.pos.z - c.z); J.input.pitch = 0; } J.input.lockAim = 0;
    w.__d = Math.hypot(f.pos.x - p.pos.x, f.pos.z - p.pos.z);
  }, 30);
});
/** Espera tempo da simulação (no SwiftShader ela anda mais devagar que o relógio). */
async function wait(page: Page, sec: number) {
  const t = await page.evaluate(() => (window as any).__juizo.match.simT as number);
  await page.waitForFunction((x: number) => (window as any).__juizo.match.simT >= x, t + sec, { timeout: 60_000, polling: 30 });
}
const shot = async (page: Page, n: string) => { const f = `shots/tmp/playtest-${n}-${size}.png`; await page.screenshot({ path: f, timeout: 60_000 }); log('print', f); };
const near = (page: Page, d: number) => page.waitForFunction((x: number) => (window as any).__d < x, d, { timeout: 60_000, polling: 30 });
async function click(page: Page, after: number) { await page.mouse.move(width / 2, height / 2); await page.mouse.down(); await wait(page, 0.1); await page.mouse.up(); await wait(page, after); }
const open = async (q: string) => { const g = await openGame(s, `${q}&${GFX}`, { width, height }); await waitReady(g.page, 120_000); return g; };

let bad = 0;
try {
  if (which === 'licao') {
    const { page, errors } = await open('scene=lesson&lesson=passos');
    await aim(page);
    const st = () => page.evaluate(() => { const J = (window as any).__juizo, q = (c: string) => document.querySelector(`#lesson .ls-${c}`)?.textContent; const seta = document.querySelector('#hud .cutside')?.className.replace('cutside', '').trim(); const P = J.match.player, I = J.match.inputs[P.id]; return { passo: J.match.lesson.step ?? J.match.lesson.count, seta, corte: P.combat.cut, mira: I.pitch.toFixed(2), postura: (I.buttons >> 12) & 3, alvo: I.lockTarget, lockAim: J.input.lockAim.toFixed(2), lado: J.match.player.combat.side, meta: q('goal'), teclas: q('keys'), dica: q('tip') }; });
    await page.keyboard.down('KeyW'); await near(page, 1.75); await page.keyboard.up('KeyW');
    await wait(page, 0.4); await page.keyboard.press('Tab'); await wait(page, 0.6); log('perto e travado', await st()); await shot(page, 'licao-1');
    await click(page, 1.3); log('1º corte, sem tecla', await st());
    await click(page, 1.3); log('2º corte, sem tecla', await st()); await shot(page, 'licao-2');
    await page.keyboard.press('KeyD'); await click(page, 1.3); log('toque em D e clique', await st());
    await wait(page, 5); log('5 s sem fazer nada', await st()); await shot(page, 'licao-3');
    for (const k of ['KeyD', 'KeyA']) {
      if (await page.evaluate(() => (window as any).__d > 1.55)) { await page.keyboard.down('KeyW'); await near(page, 1.5); await page.keyboard.up('KeyW'); await wait(page, 0.4); }
      await page.keyboard.down(k); await wait(page, 0.1); await shot(page, `licao-${k}`); log(`segurando ${k}, antes do clique`, await st());
      await page.mouse.move(width / 2, height / 2); await page.mouse.down(); await wait(page, 0.1); await page.mouse.up();
      await wait(page, 0.18); log(`segurando ${k}, armando`, await st()); await shot(page, `licao-armado-${k}`);
      await wait(page, 1.3); await page.keyboard.up(k); log(`segurando ${k}`, await st());
    }
    bad = errors.filter((e) => !/popErrorScope/.test(e)).length;
  } else if (which === 'bandagem') {
    const { page, errors } = await open('scene=duel&loadout=duelist&foe=mail&diff=escudeiro');
    await aim(page);
    const st = () => page.evaluate(() => {
      const J = (window as any).__juizo, p = J.match.player, row = [...document.querySelectorAll('#keyhints .kh')].find((e) => /bandage|enfaix/.test(e.textContent ?? '')), to = document.querySelector('#hud .toast')!;
      // o aviso do meio e a barra (bandagem e elixir)
      const q = (c: string) => document.querySelector(`#hud .${c}:not(.hidden)`);
      const meio = q('bleed-mid')?.textContent ?? '(nenhum)', barra = q('act-bar');
      return { meio, barra: barra ? `${barra.textContent} ${(barra.querySelector('i') as HTMLElement).style.width}` : '(nenhuma)', acao: p.combat.act, sangra: p.bleed.toFixed(2), bandagens: p.eq.bandages, inimigo: (window as any).__d?.toFixed(1), painel: row ? `${row.className} | ${row.textContent}` : 'sem linha', aviso: to.classList.contains('on') ? to.textContent : '(nenhum)' };
    });
    // o adversário fica parado; a interrupção sai dentro do passo da sim, como a de um golpe que fere (hits.ts)
    await page.evaluate(() => {
      const w = window as any, m = w.__juizo.match, L: string[] = (w.__log = []), to = document.querySelector('#hud .toast')!;
      m.bots[m.foe.id] = null; m.player.bleed = 2;
      new MutationObserver(() => L.push(`aviso "${to.textContent}" (ação ${m.player.combat.act})`)).observe(to, { childList: true });
      const o = m.sim.step.bind(m.sim);
      m.sim.step = (i: unknown) => { o(i); if (w.__hit) { w.__hit = false; L.push('golpe interrompe'); m.player.combat.interrupt(); } };
    });
    const took = async () => page.evaluate(() => (window as any).__log.splice(0));
    await wait(page, 0.3); log('sangrando 2/s', await st()); await shot(page, 'bandagem-1');
    await page.keyboard.press('KeyB'); await wait(page, 0.9); log('B apertado', await st()); await shot(page, 'bandagem-2');
    await page.evaluate(() => { (window as any).__hit = true; }); await wait(page, 0.3); log('interrompida', await st(), await took()); await shot(page, 'bandagem-3');
    await wait(page, 2.5);
    await page.evaluate(() => { (window as any).__juizo.match.player.bleed = 2; });
    await click(page, 0.12); await page.keyboard.press('KeyB'); await wait(page, 1.5); log('B no meio de um golpe', await st(), await took());
    await wait(page, 3.2); await page.evaluate(() => { (window as any).__juizo.match.player.bleed = 3; }); await wait(page, 0.3); log('sangrando 3/s, longe', await st());
    await page.keyboard.down('KeyW'); await near(page, 3.5); await page.keyboard.up('KeyW');
    await page.evaluate(() => { (window as any).__juizo.match.player.bleed = 3; }); await wait(page, 0.3); log('sangrando 3/s, perto', await st()); await shot(page, 'bandagem-4');
    await page.evaluate(() => { (window as any).__juizo.match.player.bleed = 0; }); await wait(page, 0.2);
    await page.keyboard.press('KeyB'); await wait(page, 0.2); log('B sem ferida', await st());
    await page.evaluate(() => { const p = (window as any).__juizo.match.player; p.bleed = 1; p.eq.bandages = 0; }); await wait(page, 0.2);
    await page.keyboard.press('KeyB'); await wait(page, 0.2); log('B sem bandagens', await st());
    bad = errors.filter((e) => !/popErrorScope/.test(e)).length;
  } else if (which === 'morte') {
    const { page, errors } = await open('scene=duel&loadout=duelist&foe=mail&diff=escudeiro');
    await aim(page); await wait(page, 0.5); await shot(page, 'luta');
    await page.evaluate(() => { (window as any).__juizo.match.player.bleed = 1; }); await wait(page, 0.2);
    log('antes de morrer, aviso no meio:', await page.evaluate(() => document.querySelector('#hud .bleed-mid:not(.hidden)')?.textContent ?? '(nenhum)'));
    await page.evaluate(() => { const m = (window as any).__juizo.match, p = m.player; p.bleed = 3; p.bled = 28; p.hp = 1; p.killer = m.foe.id; });
    await page.waitForFunction(() => (window as any).__juizo.match.player.dead, null, { timeout: 60_000, polling: 50 });
    for (let i = 0; i < 30; i++) {
      await page.waitForTimeout(600);
      if (await page.evaluate(() => { const e = document.querySelector('#hud .end')!; return !e.classList.contains('hidden') && Number(getComputedStyle(e).opacity) > 0.9; })) break;
      if (i > 2) await page.keyboard.press('Space'); // pula o replay
    }
    await page.waitForTimeout(1500); log((await page.evaluate(() => document.querySelector('#hud .end')?.textContent))?.replace(/\s+/g, ' ')); await shot(page, 'morte');
    log('lembrete:', await page.evaluate(() => document.querySelector('#hud .end-tip:not(.hidden)')?.textContent ?? '(nenhum)'), '| aviso no meio:', await page.evaluate(() => document.querySelector('#hud .bleed-mid:not(.hidden)')?.textContent ?? '(nenhum)'));
    bad = errors.filter((e) => !/popErrorScope/.test(e)).length;
  } else if (which === 'menu') {
    const { page, errors } = await open('scene=menu');
    await shot(page, 'menu');
    const press = (sel: string) => page.evaluate((q: string) => { const b = document.querySelector(q) as HTMLElement | null; b?.click(); return !!b; }, sel);
    await press('[data-p="duel"]'); await page.waitForTimeout(800); await shot(page, 'menu-duelo');
    log('à vista (y, altura da janela)', await page.evaluate(() => [...document.querySelectorAll('[data-panel="duel"] [data-a="fight"], [data-panel="duel"] [data-g="difficulty"]')].map((e) => { const r = e.getBoundingClientRect(); return `${(e.textContent ?? '').trim().slice(0, 14)} ${r.top.toFixed(0)}–${r.bottom.toFixed(0)}`; }).concat(`janela ${innerHeight}`)));
    const classes = await page.evaluate(() => [...document.querySelectorAll('[data-panel="duel"] .card[data-g="loadout"]')].map((e) => (e as HTMLElement).dataset.v!));
    for (const c of classes) {
      await press(`[data-panel="duel"] .card[data-g="loadout"][data-v="${c}"]`); await page.waitForTimeout(150);
      log(c.padEnd(13), await page.evaluate(() => [...document.querySelectorAll('.preview .pv-row')].map((r) => `${r.querySelector('span')?.textContent} ${r.querySelector('.pv-val')?.textContent} ${r.querySelectorAll('b.on').length}/5`).join(' · ') + ' | ' + (document.querySelector('.preview .pv-tip')?.textContent ?? '')));
    }
    await press('[data-panel="duel"] .card[data-g="loadout"][data-v="shieldbearer"]'); await page.waitForTimeout(800); await shot(page, 'menu-ficha');
    await press('[data-p="team"]'); await page.waitForTimeout(600); await shot(page, 'menu-times');
    log('times: à vista', await page.evaluate(() => [...document.querySelectorAll('[data-panel="team"] [data-a="team"], [data-panel="team"] [data-g="difficulty"]')].map((e) => { const r = e.getBoundingClientRect(); return `${(e.textContent ?? '').trim()} ${r.top.toFixed(0)}–${r.bottom.toFixed(0)}`; }).concat(`janela ${innerHeight}`)));
    await press('[data-p="controls"]'); await page.waitForTimeout(500); await shot(page, 'menu-controles');
    bad = errors.filter((e) => !/popErrorScope/.test(e)).length;
  } else if (which === 'aparo') {
    const { page, errors } = await open('scene=duel&loadout=duelist&foe=mail&diff=escudeiro');
    await aim(page); log('painel de teclas', await page.evaluate(() => [...document.querySelectorAll('#keyhints .kh')].map((e) => (e.textContent ?? '').trim()).join(' · ')));
    await page.keyboard.down('KeyW'); await near(page, 2.4); await page.keyboard.up('KeyW');
    // congela a sim no instante em que o aviso entra em cada estado, para o print pegar o que se vê
    for (const [n, q] of [['armando', '.threat:not(.hidden):not(.win):not(.perfect)'], ['janela', '.threat.win:not(.perfect)'], ['perfeito', '.threat.perfect']]) {
      await page.waitForFunction((sel: string) => {
        const w = window as any, sim = w.__juizo.match.sim;
        sim.knights[0].hp = 100; sim.knights[0].bleed = 0;
        if (!document.querySelector(`#hud ${sel}`)) return false;
        w.__step = sim.step; sim.step = () => {};
        return true;
      }, q, { timeout: 60_000, polling: 'raf' });
      log(n, await page.evaluate(() => { const l = document.querySelector('#hud .th-lbl')!, r = l.getBoundingClientRect(); return `"${l.textContent}" ${getComputedStyle(l).fontSize}, x ${r.left.toFixed(0)}–${r.right.toFixed(0)}, y ${r.top.toFixed(0)}–${r.bottom.toFixed(0)} de ${innerHeight}`; }));
      await shot(page, `aparo-${n}`);
      await page.evaluate(() => { const w = window as any; w.__juizo.match.sim.step = w.__step; });
    }
    bad = errors.filter((e) => !/popErrorScope/.test(e)).length;
  } else if (which === 'pausa') {
    const { page, errors } = await open('scene=duel&loadout=duelist&foe=mail&diff=escudeiro');
    await wait(page, 0.5); await page.keyboard.press('Escape'); await page.waitForTimeout(1200); await shot(page, 'pausa');
    log('gráficos', await page.evaluate(() => [...document.querySelectorAll('.pause-presets button')].map((e) => { const c = getComputedStyle(e); return `${e.textContent}${e.classList.contains('on') ? '*' : ''} ${c.color} em ${c.backgroundColor}${e.scrollWidth > e.clientWidth ? ' CORTADO' : ''}`; }).join(' · ')));
    bad = errors.filter((e) => !/popErrorScope/.test(e)).length;
  } else throw new Error(`caso desconhecido: ${which}`);
  log(bad ? `ERROS no console: ${bad}` : 'console sem erros');
} catch (e) { bad++; log('FALHOU', String(e).slice(0, 600)); } finally { await s.close(); }
process.exit(bad ? 1 : 0);
