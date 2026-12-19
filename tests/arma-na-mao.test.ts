import { expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput } from '../src/sim/input.ts';
const BTN_ATTACK = BTN.ATTACK;
import { flatWorld } from '../src/sim/world/arenas.ts';
import { B } from '../src/sim/skeleton.ts';

/** Ângulo mediano (graus) entre a mão direita física e a do fantasma enquanto o bot atira (fora da recarga). */
async function weaponTilt(loadout: string) {
  const { DuelBot } = await import('../src/sim/ai/duelist.ts');
  const sim = await Sim.create({ seed: 11, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, loadout, 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: 10 }, Math.PI, 'duelist', 'V');
  v.hp = 1e5;
  const bot = new DuelBot(a, 'campeao', 4);
  const ia = neutralInput(0), iv = neutralInput(Math.PI);
  const ang: number[] = [];
  for (let i = 0; i < 60 * 10; i++) {
    bot.think(v, ia);
    sim.step([ia, iv]);
    if (i < 60 || a.state !== 'stand' || a.combat.act === 'reload') continue;
    const q = a.body.rot[B.HandR], g = a.ghost.rot[B.HandR];
    ang.push(2 * Math.acos(Math.min(1, Math.abs(q.x * g.x + q.y * g.y + q.z * g.z + q.w * g.w))) * 57.3);
  }
  sim.dispose();
  ang.sort((m, n) => m - n);
  return ang[ang.length >> 1];
}

// a junta do pulso físico torce ±12° e dobra 70°/40°: a besta segurada "de lado" (como espada) ficava de coronha em pé
// (~70° fora da mira) e o cajado ~60° fora; agora o fantasma só pede o que o braço alcança
it('a besta fica deitada na mira e o cajado onde a animação põe', async () => {
  expect(await weaponTilt('crossbowman')).toBeLessThan(25);
  expect(await weaponTilt('sorcerer')).toBeLessThan(15);
}, 120000);

// cajado: a mão esquerda ia 42 cm abaixo da direita, fora do alcance do braço em guarda, e boiava na barriga a ~25 cm
// do cajado; agora segura um palmo acima da direita, parado e conjurando
it('a mão esquerda do feiticeiro segura o cajado, parado e conjurando', async () => {
  const { GRIP_LOCAL } = await import('../src/sim/skeleton.ts');
  const { qRot, v3 } = await import('../src/sim/math.ts');
  const sim = await Sim.create({ seed: 3, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'sorcerer', 'A');
  const inp = neutralInput(0);
  const gap = () => {
    const g = (h: number) => { const r = qRot(v3(), a.body.rot[h], GRIP_LOCAL); return v3(a.body.pos[h].x + r.x, a.body.pos[h].y + r.y, a.body.pos[h].z + r.z); };
    const r = g(B.HandR), l = g(B.HandL), z = qRot(v3(), a.body.rot[B.HandR], v3(0, 0, 1)), off = a.anim.leftHandOffset;
    return Math.hypot(l.x - r.x - z.x * off, l.y - r.y - z.y * off, l.z - r.z - z.z * off);
  };
  for (let t = 0; t < 100; t++) {
    inp.buttons = t >= 40 ? BTN_ATTACK : 0;
    sim.step([inp]);
    if (t === 39 || t === 99) expect(gap(), t === 39 ? 'parado' : 'conjurando').toBeLessThan(0.04);
  }
  sim.dispose();
}, 60000);
