// O lado do próximo corte: a seta do HUD e a sim usam a mesma regra (nextCut), então a seta nunca mente.
import { describe, expect, it } from 'vitest';
import { Match } from '../src/game/match.ts';
import { LESSONS } from '../src/game/lessons.ts';
import { nextCut, type NextCut } from '../src/sim/combat/combat.ts';
import { WEAPONS, type WeaponTypeId } from '../src/sim/data.ts';
import { BTN, neutralInput, STANCE, withStance } from '../src/sim/input.ts';
import { cutMark } from '../src/ui/hud.ts';

const create = () => Match.create({ mode: 'lesson', lesson: 'passos', seed: 3, loadout: 'duelist', foe: 'gambeson', difficulty: 'cavaleiro', ai: 'idle' });

describe('lado do próximo corte', () => {
  for (const weapon of ['longsword', 'axe', 'mace'] as WeaponTypeId[]) {
    it(`o previsto é o que sai (${weapon}): A, D, sem tecla, posturas, câmera alta e sequência`, async () => {
      const m = await create();
      const me = m.player!, c = me.combat;
      me.eq.weapon!.type = weapon;
      const head = WEAPONS[weapon].head;
      const frame = neutralInput(me.yaw);
      const keys = [-1, 0, 0, 1, 0], stances = [0, STANCE.left, STANCE.top, STANCE.right], pitches = [0, 0.3, -0.4, 0.8];
      const seen = new Set<string>();
      let cuts = 0, finishers = 0;
      for (const stance of stances) for (const pitch of pitches) {
        // cliques seguidos (encadeia: é assim que sai o golpe final do machado e da maça) e depois um respiro
        for (let i = 0; i < 60 * 9; i++) {
          frame.moveX = keys[cuts % keys.length]; // a tecla muda a cada corte que sai
          frame.pitch = pitch;
          frame.buttons = withStance(i % 12 < 2 && i < 60 * 7 ? BTN.ATTACK : 0, stance);
          me.stamina = 100;
          const want: NextCut = nextCut(c, head, frame), mark = cutMark(me, frame)!;
          const wasCut = c.act === 'cut', wasWind = c.phase === 'wind';
          m.step({ ...frame });
          m.pending.length = 0;
          if (c.act !== 'cut' || (wasCut && (wasWind || c.phase !== 'wind'))) continue;
          cuts++;
          expect({ side: c.side, cut: c.cut, chosen: c.cutChosen }).toEqual(want);
          // a seta mostrada antes do clique (fora de um corte) e durante o golpe dizem o mesmo lado
          const from = c.cut === 'v' ? 'top' : c.side > 0 ? 'left' : 'right';
          if (!wasCut) expect(mark.from).toBe(from);
          expect(cutMark(me, frame)!.from).toBe(from);
          if (c.finisher > 1) finishers++;
          seen.add(`${stance}|${frame.moveX}|${c.cut}`);
        }
      }
      expect(cuts).toBeGreaterThan(60);
      expect([...seen].some((s) => s.startsWith('0|1|') && !s.endsWith('v'))).toBe(true);
      expect([...seen].some((s) => s.startsWith('0|-1|') && !s.endsWith('v'))).toBe(true);
      expect(finishers > 0).toBe(weapon !== 'longsword');
      m.sim.dispose();
    }, 60_000);
  }

  it('sem tecla a seta é fraca e alterna; com A acende à esquerda, com D à direita', async () => {
    const m = await create();
    const me = m.player!, frame = neutralInput(me.yaw);
    expect(cutMark(me, frame)).toEqual({ from: me.combat.side > 0 ? 'right' : 'left', on: false });
    expect(cutMark(me, { ...frame, moveX: -1 })).toEqual({ from: 'left', on: true });
    expect(cutMark(me, { ...frame, moveX: 1 })).toEqual({ from: 'right', on: true });
    expect(cutMark(me, { ...frame, pitch: 0.8 })).toEqual({ from: 'top', on: true });
    // clique que não é corte: sem seta
    me.combat.grip = 'half';
    expect(cutMark(me, frame)).toBeNull();
    me.combat.grip = 'normal';
    for (const t of ['bow', 'crossbow', 'staff', 'spear'] as WeaponTypeId[]) { me.eq.weapon!.type = t; expect(cutMark(me, frame)).toBeNull(); }
    m.sim.dispose();
  }, 60_000);
});

describe('lição 1: a tecla exata', () => {
  const cases = [
    { nome: 'da direita (D)', moveX: 1, pitch: 0, veio: 'da direita', falta: 'da esquerda', tecla: 'A' },
    { nome: 'da esquerda (A)', moveX: -1, pitch: 0, veio: 'da esquerda', falta: 'da direita', tecla: 'D' },
    { nome: 'de cima', moveX: 0, pitch: 0.8, veio: 'de cima', falta: 'da esquerda', tecla: 'A' },
  ];
  for (const k of cases) {
    it(`primeiro corte ${k.nome}: o passo seguinte manda segurar ${k.tecla}, e a dica fica na tela`, async () => {
      const def = LESSONS[0];
      const m = await create();
      const run = m.lesson!, me = m.player!, foe = run.foe, frame = neutralInput(me.yaw);
      const cut = (moveX: number, pitch: number) => {
        for (let i = 0; i < 90; i++) {
          frame.yaw = Math.atan2(foe.pos.x - me.pos.x, foe.pos.z - me.pos.z); frame.lockTarget = foe.id;
          frame.moveZ = 0; frame.moveX = i < 4 ? moveX : 0; frame.pitch = pitch; frame.buttons = i < 2 ? BTN.ATTACK : 0;
          m.step({ ...frame }); m.pending.length = 0;
        }
      };
      for (let i = 0; i < 60 * 20 && run.count < 2; i++) {
        frame.yaw = Math.atan2(foe.pos.x - me.pos.x, foe.pos.z - me.pos.z);
        const d = me.distanceTo(foe);
        frame.moveZ = d > 1.5 ? 1 : 0; frame.lockTarget = d < 2 ? foe.id : -1;
        m.step({ ...frame }); m.pending.length = 0;
      }
      expect(run.count).toBe(2);
      expect(run.goal).toContain('A (esquerda) ou D (direita)');
      cut(k.moveX, k.pitch);
      expect(run.count).toBe(3);
      expect(run.goal).toBe(`Esse veio ${k.veio}. Agora um ${k.falta}: segure ${k.tecla} e clique.`);
      expect(run.keys).toBe(`segure ${k.tecla} + botão esquerdo`);
      // o lado errado: a dica nomeia a tecla certa e não some com o tempo
      cut(k.tecla === 'A' ? 1 : -1, 0);
      expect(run.count).toBe(3);
      expect(run.tip).toContain(`Segure ${k.tecla} enquanto clica`);
      const tip = run.tip;
      for (let i = 0; i < 60 * 10; i++) { frame.moveX = 0; frame.buttons = 0; m.step({ ...frame }); m.pending.length = 0; }
      expect(run.tip).toBe(tip);
      cut(k.tecla === 'A' ? -1 : 1, 0);
      expect(run.done).toBe(true);
      expect(def.need).toBe(4);
      m.sim.dispose();
    }, 60_000);
  }

  it('golpe no vazio: diz se foi de longe ou baixo demais, e a dica sai quando o golpe acerta', async () => {
    const m = await create();
    const run = m.lesson!, me = m.player!, foe = run.foe, frame = neutralInput(me.yaw);
    const aim = () => { frame.yaw = Math.atan2(foe.pos.x - me.pos.x, foe.pos.z - me.pos.z); };
    const walkTo = (d: number, lock: boolean) => {
      for (let i = 0; i < 60 * 20; i++) {
        aim(); frame.buttons = 0; frame.moveX = 0; frame.lockTarget = lock ? foe.id : -1;
        const x = me.distanceTo(foe); frame.moveZ = x > d + 0.02 ? Math.min(1, (x - d) * 1.5 + 0.12) : x < d - 0.06 ? -0.3 : 0;
        m.step({ ...frame }); m.pending.length = 0;
        if (Math.abs(x - d) < 0.05 && i > 30) break;
      }
    };
    const cut = (moveX: number, pitch: number) => {
      for (let i = 0; i < 90; i++) { aim(); frame.lockTarget = foe.id; frame.moveZ = 0; frame.moveX = i < 4 ? moveX : 0; frame.pitch = pitch; frame.buttons = i < 2 ? BTN.ATTACK : 0; m.step({ ...frame }); m.pending.length = 0; }
    };
    // o passo de chegar perto só fecha onde o corte parado alcança
    walkTo(2.3, false);
    expect(run.count).toBe(0);
    walkTo(1.7, false);
    expect(run.count).toBe(1);
    walkTo(2.45, true);
    expect(run.count).toBe(2);
    cut(1, 0);
    expect(run.count).toBe(2);
    expect(run.tip).toMatch(/Passou no vazio\. Chegue mais perto/);
    walkTo(1.75, true);
    cut(-1, -0.45);
    expect(run.count).toBe(2);
    expect(run.tip).toMatch(/baixo demais\. Suba a mira/);
    walkTo(1.6, true);
    cut(1, 0);
    expect(run.count).toBe(3);
    expect(run.tip).toBeNull();
    m.sim.dispose();
  }, 60_000);
});
