// Fumaça do painel de saque no browser: E abre o baú, arrastar com o mouse veste e empunha, duplo clique pega a
// bandagem, arrastar o elmo para a esquerda larga no chão, Esc fecha sem pausar, I reabre e E fecha. Sem erros.
import { mkdirSync } from 'node:fs';
import { startSession, openGame, waitReady } from './lib/browser.ts';

mkdirSync('shots', { recursive: true });
const s = await startSession();
const fails: string[] = [];
const ok = (cond: unknown, what: string) => { console.log(`${cond ? 'ok  ' : 'FALHA'} ${what}`); if (!cond) fails.push(what); };
let bad: string[] = [];
try {
  const size = process.argv.includes('--small') ? { width: 1024, height: 576 } : undefined;
  const { page, errors } = await openGame(s, 'scene=br&preset=baixo&backend=webgl2&seed=4', size);
  await waitReady(page, 240_000);
  await page.waitForFunction(() => (window as any).__juizo?.match?.cfg?.mode === 'br', null, { timeout: 120_000 });
  await page.waitForTimeout(1500);
  // no baú, com itens conhecidos e ninguém por perto
  await page.evaluate(async () => {
    const J = (window as any).__juizo, m = J.match, sim = m.sim, br = sim.br, p = m.player;
    const mod = '/src/sim/knight/equipment.ts'; // o Vite serve o módulo do jogo
    const { makeArmor, makeWeapon } = await import(/* @vite-ignore */ mod);
    const c = br.containers.filter((x: any) => x.kind === 'chest')[0];
    for (const k of sim.knights) if (k !== p) k.teleport(k.pos.x + 900, k.pos.y + 50, k.pos.z);
    const ground = sim.phys.groundHeight(c.reach.x, c.reach.z, c.pos.y + 3, c.pos.y);
    p.teleport(c.reach.x, ground + 0.1, c.reach.z);
    const own = (it: any) => { it.uid = br.newUid(); return it; };
    c.items = [own(makeArmor('cuirass')), own(makeWeapon('longsword', 'fine')), own({ kind: 'bandage', uid: 0 })];
    p.eq.armor.helmet = own(makeArmor('kettle')); p.onArmorChanged();
    J.chest = c.id;
  });
  await page.waitForTimeout(600);
  // espera a sim andar (o SwiftShader dá poucos quadros por segundo; a ação vai na entrada do próximo passo)
  const settle = async (sec = 0.35) => {
    const t0 = await page.evaluate(() => (window as any).__juizo.match.sim.time);
    await page.waitForFunction((t: number) => (window as any).__juizo.match.sim.time > t, t0 + sec, { timeout: 60_000, polling: 100 });
    await page.waitForTimeout(400); // o painel redesenha
  };
  // tecla segurada um instante (o SwiftShader desenha poucos quadros por segundo: um toque rápido cairia entre dois passos)
  // segura até a sim dar alguns passos (na nuvem um quadro pode levar mais de um segundo)
  const press = async (k: string) => {
    const t0 = await page.evaluate(() => (window as any).__juizo.match.sim.tick);
    await page.keyboard.down(k);
    await page.waitForFunction((t: number) => (window as any).__juizo.match.sim.tick > t + 2, t0, { timeout: 60_000, polling: 50 });
    await page.keyboard.up(k);
  };
  await settle(0.5);
  await press('KeyE');
  await settle();
  const open = await page.evaluate(() => { const J = (window as any).__juizo; return { sim: J.match.sim.br.panel(J.match.player)?.container, dom: !document.getElementById('invpanel')!.classList.contains('hidden') }; });
  ok(open.dom, 'E abre o painel na tela');
  ok(open.sim !== undefined && open.sim >= 0, `a sim abriu o baú (${open.sim})`);
  await page.screenshot({ path: 'shots/saque-fluxo-aberto.jpg', type: 'jpeg', quality: 80, timeout: 120_000 });

  const drag = async (fromSel: string, toSel: string) => {
    const a = await page.locator(fromSel).first().boundingBox(), b = await page.locator(toSel).first().boundingBox();
    if (!a || !b) { console.log('sem caixa para', fromSel, toSel); return; }
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(a.x + a.width / 2 + ((b.x + b.width / 2) - (a.x + a.width / 2)) * i / 8, a.y + a.height / 2 + ((b.y + b.height / 2) - (a.y + a.height / 2)) * i / 8);
    await page.mouse.up();
    await settle();
  };
  const st = () => page.evaluate(() => {
    const J = (window as any).__juizo, p = J.match.player, br = J.match.sim.br;
    return { chest: p.eq.armor.chest?.piece ?? null, helm: p.eq.armor.helmet?.piece ?? null, swords: p.eq.swords.map((w: any) => w?.type ?? null), active: p.eq.active,
      bandages: p.eq.bandages, ground: br.ground.map((g: any) => g.item.piece ?? g.item.kind), panel: br.panel(p)?.container ?? null, paused: document.body.classList.contains('paused') };
  });
  const b0 = (await st()).bandages;
  await drag('#invpanel .inv-sec[data-drop="32"] .it:has-text("Couraça")', '#invpanel .s-chest');
  ok((await st()).chest === 'cuirass', 'arrastar a couraça para o peitoral veste');
  await drag('#invpanel .inv-sec[data-drop="32"] .it:has-text("Espada longa")', '#invpanel .s-w0');
  const s2 = await st();
  ok(s2.swords[0] === 'longsword' && s2.active === 0, `arrastar a espada para a Arma 1 empunha (${s2.swords} ativo ${s2.active})`);
  await page.locator('#invpanel .inv-sec[data-drop="32"] .it:has-text("Bandagem")').first().dblclick();
  await settle();
  ok((await st()).bandages === b0 + 1, 'duplo clique pega a bandagem');
  await drag('#invpanel .s-helmet .it', '#invpanel .inv-ground');
  const s3 = await st();
  ok(s3.helm === null && s3.ground.includes('kettle'), `arrastar o elmo para a esquerda larga no chão (${s3.ground})`);
  ok(await page.locator('#invpanel .inv-ground .it:has-text("Chapéu de ferro")').count() === 1, 'o elmo largado aparece em "No chão"');
  await page.locator('#invpanel .inv-ground .it:has-text("Chapéu de ferro")').first().click({ button: 'right' });
  await settle();
  ok((await st()).helm === 'kettle', 'botão direito pega o elmo do chão e veste');
  await page.screenshot({ path: 'shots/saque-fluxo-depois.jpg', type: 'jpeg', quality: 80, timeout: 120_000 });
  await press('Escape');
  await settle();
  const s4 = await st();
  ok(s4.panel === null && !s4.paused, 'Esc fecha o painel sem pausar');
  await press('KeyI');
  await settle();
  ok((await st()).panel !== null, 'I reabre');
  await press('KeyE');
  await settle();
  ok((await st()).panel === null, 'E fecha');
  await settle(0.5);
  ok((await st()).panel === null, 'o E que fechou não reabre');
  bad = errors.filter((e) => !/popErrorScope/.test(e));
} finally { await s.close(); }
console.log(bad.length ? 'ERROS: ' + bad.join(' | ') : 'sem erros no console');
process.exit(bad.length || fails.length ? 1 : 0);
