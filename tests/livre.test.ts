// Câmera livre: o cavaleiro vira para onde anda; ao golpear vira para a câmera; S + esquerdo rola para trás e corta.
import { describe, expect, it } from 'vitest';
import { Sim } from '../src/sim/sim.ts';
import { BTN, neutralInput, type InputFrame } from '../src/sim/input.ts';
import { flatWorld } from '../src/sim/world/arenas.ts';
import { LOADOUTS } from '../src/sim/data.ts';
import { B } from '../src/sim/skeleton.ts';
import { wrapAngle } from '../src/sim/math.ts';
import type { Knight } from '../src/sim/knight/knight.ts';
import { FreeControl } from '../src/ui/freecam.ts';

async function setup() {
  const sim = await Sim.create({ seed: 9, mode: 'sandbox', world: flatWorld() });
  const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, 'fullplate', 'A');
  const v = sim.addKnight({ x: 0, y: 0, z: 8 }, Math.PI, 'gambeson', 'V');
  const iv = neutralInput(Math.PI);
  for (let i = 0; i < 60; i++) sim.step([neutralInput(0), iv]);
  return { sim, a, v, iv };
}

/** Um passo com a câmera livre: teclado (relativo à câmera), yaw da câmera e botões crus. */
function step(sim: Sim, fc: FreeControl, a: Knight, iv: InputFrame, cam: number, mx: number, mz: number, buttons: number) {
  const f: InputFrame = { ...neutralInput(cam), moveX: mx, moveZ: mz, buttons };
  fc.apply(f, { yaw: a.yaw, state: a.state, busy: a.combat.act !== 'none' });
  sim.step([f, iv]);
  return f;
}

describe('câmera livre', () => {
  it('modo solto: andando, o cavaleiro vira para onde anda (não encara a câmera)', async () => {
    const { sim, a, iv } = await setup();
    const fc = new FreeControl();
    fc.follow = false;
    const x0 = a.pos.x;
    for (let i = 0; i < 90; i++) step(sim, fc, a, iv, 0, 1, 0, 0); // D com a câmera para +Z
    // direita da câmera olhando para +Z é -X: anda para -X e vira para lá
    expect(a.pos.x).toBeLessThan(x0 - 1);
    expect(Math.abs(wrapAngle(a.yaw + Math.PI / 2))).toBeLessThan(0.2);
    // parado: não volta a encarar a câmera
    for (let i = 0; i < 30; i++) step(sim, fc, a, iv, 0, 0, 0, 0);
    expect(Math.abs(wrapAngle(a.yaw + Math.PI / 2))).toBeLessThan(0.2);
    sim.dispose();
  });

  it('golpe apertado de costas para a câmera: vira e o corte sai para onde a câmera olha', async () => {
    const { sim, a, iv } = await setup();
    const fc = new FreeControl();
    // cavaleiro olhando para +Z, câmera para -Z
    let startYaw = NaN;
    for (let i = 0; i < 60; i++) {
      step(sim, fc, a, iv, Math.PI, 0, 0, i < 2 ? BTN.ATTACK : 0);
      if (Number.isNaN(startYaw) && a.combat.act === 'cut') startYaw = a.yaw;
    }
    expect(Number.isNaN(startYaw)).toBe(false);
    expect(Math.abs(wrapAngle(startYaw - Math.PI))).toBeLessThan(0.75);
    sim.dispose();
  });

  it('S + esquerdo: rola para trás e corta saindo do rolamento', async () => {
    const { sim, a, iv } = await setup();
    const fc = new FreeControl();
    let rolled = false, cutAfter = false;
    const z0 = a.pos.z;
    for (let i = 0; i < 100; i++) {
      step(sim, fc, a, iv, 0, 0, -1, i < 2 ? BTN.ATTACK : 0);
      if (a.state === 'roll') rolled = true;
      if (rolled && a.combat.act === 'cut') cutAfter = true;
    }
    expect(rolled).toBe(true);
    expect(cutAfter).toBe(true);
    expect(a.pos.z).toBeLessThan(z0 - 0.5); // foi para trás (a câmera olha para +Z)
    sim.dispose();
  });
});

describe('painel na câmera livre', () => {
  it('mostra o recuo com corte perto do inimigo', async () => {
    const { keyRows } = await import('../src/ui/keyhints.ts');
    const { sim, a, v } = await setup();
    v.pos.z = 2; // perto
    const rows = keyRows({ me: a, foe: v, threat: null, loot: null, guardDir: false, locked: false, freeCam: true });
    // painel fixo: tudo que dá para fazer aparece; o recuo com corte está aceso perto do inimigo
    const back = rows.find((r) => r.k === 'S+Esq');
    expect(back).toBeTruthy();
    expect(back!.off).toBeFalsy();
    expect(back!.t).toBe('recuo com corte');
    sim.dispose();
  });

  it('o recuo diz o golpe da arma: pancada na maça, machadada no machado, estocada na lança', async () => {
    const { keyRows } = await import('../src/ui/keyhints.ts');
    const sim = await Sim.create({ seed: 9, mode: 'sandbox', world: flatWorld() });
    const v = sim.addKnight({ x: 0, y: 0, z: 2 }, Math.PI, 'gambeson', 'V');
    const want: Record<string, string> = { maceman: 'recuo com pancada', axeman: 'recuo com machadada', spearman: 'recuo com estocada', mail: 'recuo com corte' };
    for (const [lo, txt] of Object.entries(want)) {
      const a = sim.addKnight({ x: 0, y: 0, z: 0 }, 0, lo, lo);
      const rows = keyRows({ me: a, foe: v, threat: null, loot: null, guardDir: false, locked: false, freeCam: true });
      expect(rows.find((r) => r.k === 'S+Esq')?.t, lo).toBe(txt);
    }
    sim.dispose();
  });
});

describe('mira do centro da tela', () => {
  it('o raio acha a parte do corpo e a zona escolhe a altura do golpe', async () => {
    const { rayPick, zoneOf } = await import('../src/ui/freecam.ts');
    const body = [{ x: 0, z: 5, pelvisY: 0.95, headY: 1.65 }];
    const head = rayPick(0, 1.7, 0, 0, 0, 1, body)!;
    expect(zoneOf(head.u).zone).toBe('cabeca');
    const d = Math.hypot(1, 0.1);
    const chest = rayPick(0, 1.7, 0, 0, -0.1 / d, 1 / d, body)!;
    expect(zoneOf(chest.u).zone).toBe('peito');
    expect(rayPick(1, 1.7, 0, 0, 0, 1, body)).toBeNull();
    // meio metro acima do elmo não conta como acerto (a mira estava "pegando" o céu sobre a cabeça)
    expect(rayPick(0, 2.3, 0, 0, 0, 1, body)).toBeNull();
    // limiares batem com os da sim: cabeça = corte alto e estocada no rosto; pernas = corte baixo
    expect(zoneOf(1).pitch).toBeGreaterThan(0.31);
    expect(zoneOf(1).pitch).toBeLessThan(0.55);
    expect(zoneOf(-0.6).pitch).toBeLessThan(-0.22);
  });

  it('golpeando com mira, o corpo vira para o ponto mas o W continua andando para onde a câmera olha', async () => {
    const fc = new FreeControl();
    const f: InputFrame = { ...neutralInput(0), moveZ: 1, buttons: BTN.ATTACK };
    fc.apply(f, { yaw: 0.4, state: 'stand', busy: false }, { yaw: 0.4, pitch: 0.22, zone: 'pescoco' });
    expect(f.yaw).toBeCloseTo(0.4);
    expect(f.pitch).toBeCloseTo(0.22);
    // mesma conta da sim: mundo = frente*z + direita*x
    const wx = Math.sin(f.yaw) * f.moveZ - Math.cos(f.yaw) * f.moveX, wz = Math.cos(f.yaw) * f.moveZ + Math.sin(f.yaw) * f.moveX;
    expect(wx).toBeCloseTo(0);
    expect(wz).toBeCloseTo(1);
  });
});

describe('trote e alvos (pesquisa de jogabilidade)', () => {
  it('andando solto na câmera livre o cavaleiro trota: mais rápido que andar e sem gastar fôlego', async () => {
    const run = async (free: boolean) => {
      const { sim, a, iv } = await setup();
      const fc = new FreeControl();
      fc.follow = false;
      const z0 = a.pos.z;
      for (let i = 0; i < 120; i++) {
        if (free) step(sim, fc, a, iv, 0, 0, 1, 0);
        else sim.step([{ ...neutralInput(0), moveZ: 1 }, iv]);
      }
      const d = a.pos.z - z0, st = a.stamina;
      sim.dispose();
      return { d, st };
    };
    const walk = await run(false), jog = await run(true);
    expect(jog.d).toBeGreaterThan(walk.d * 1.3);
    expect(jog.st).toBeGreaterThanOrEqual(99);
  });

  it('trote não vale guardando: com a guarda erguida volta ao passo', async () => {
    const { sim, a, iv } = await setup();
    const fc = new FreeControl();
    const z0 = a.pos.z;
    for (let i = 0; i < 120; i++) step(sim, fc, a, iv, 0, 0, 1, BTN.GUARD);
    const guarded = a.pos.z - z0;
    sim.dispose();
    expect(guarded).toBeLessThan(2.4);
  });

  it('mira magnética: pega o inimigo mais alinhado com a câmera no cone e segura o atual com margem', async () => {
    const { softPick } = await import('../src/ui/freecam.ts');
    const b = (x: number, z: number) => ({ x, z, pelvisY: 1, headY: 1.7 });
    // câmera olhando para +Z; um à frente levemente à esquerda, outro de lado
    const bodies = [b(0.5, 3), b(3, 1), b(0, 9)];
    expect(softPick(0, 0, 0, bodies, -1)).toBe(0);
    expect(softPick(0, 0, Math.PI, bodies, -1)).toBe(-1); // atrás: nada
    // dois quase iguais: fica com o atual
    const two = [b(0.3, 3), b(-0.35, 3)];
    expect(softPick(0, 0, 0, two, 1)).toBe(1);
  });

  it('trava pelo centro da tela, não pelo mais perto; puxão troca para o vizinho do lado certo', async () => {
    const { lockPick, lockSwitch } = await import('../src/ui/target.ts');
    // câmera olha +Z; o mais perto está de lado, o do centro está mais longe
    const foes = [{ x: 2, z: 0.5 }, { x: 0, z: 6 }, { x: -3, z: 6 }];
    expect(lockPick(0, 0, 0, foes)).toBe(1);
    // direita da câmera olhando +Z é -X: o de x=-3 está à direita na tela
    expect(lockSwitch(0, 0, 0, foes, 1, 1)).toBe(2);
    expect(lockSwitch(0, 0, 0, foes, 1, -1)).toBe(0);
  });
});

describe('estilo PUBG (padrão): o corpo segue a câmera', () => {
  it('D anda de lado sem virar o corpo; girar a câmera vira o corpo junto', async () => {
    const { sim, a, iv } = await setup();
    const fc = new FreeControl();
    const x0 = a.pos.x;
    for (let i = 0; i < 90; i++) step(sim, fc, a, iv, 0, 1, 0, 0);
    expect(a.pos.x).toBeLessThan(x0 - 1); // direita da câmera olhando +Z é -X
    expect(Math.abs(wrapAngle(a.yaw))).toBeLessThan(0.2); // continua encarando a câmera
    // câmera vira 90° para a esquerda; parado, o corpo acompanha
    for (let i = 0; i < 40; i++) step(sim, fc, a, iv, Math.PI / 2, 0, 0, 0);
    expect(Math.abs(wrapAngle(a.yaw - Math.PI / 2))).toBeLessThan(0.15);
    sim.dispose();
  });

  it('S anda de costas encarando a câmera (sem trote); W trota', async () => {
    const { sim, a, iv } = await setup();
    const fc = new FreeControl();
    const z0 = a.pos.z;
    for (let i = 0; i < 90; i++) expect(step(sim, fc, a, iv, 0, 0, -1, 0).buttons & BTN.JOG).toBe(0);
    expect(a.pos.z).toBeLessThan(z0 - 0.5);
    expect(Math.abs(wrapAngle(a.yaw))).toBeLessThan(0.2);
    expect(step(sim, fc, a, iv, 0, 0, 1, 0).buttons & BTN.JOG).toBeTruthy();
    sim.dispose();
  });
});

describe('câmera sobre o ombro', () => {
  it('o corpo olha o ponto da mira (convergência), sem mexer na inclinação quando não há alvo', () => {
    const fc = new FreeControl();
    const f: InputFrame = { ...neutralInput(0), pitch: 0.3 };
    fc.apply(f, { yaw: 0, state: 'stand', busy: false }, { yaw: 0.08, pitch: 0.3, zone: null, face: 0.08 });
    expect(f.yaw).toBeCloseTo(0.08);
    expect(f.pitch).toBeCloseTo(0.3);
  });
});

describe('modo duelo (travado): mouse vertical mexe a mira', () => {
  it('mouse para cima sobe a mira até corte vertical, para baixo desce até corte baixo; inverter troca', async () => {
    const { lockAimStep, lockedPitch, LOCK_AIM } = await import('../src/ui/input.ts');
    const { pickCut } = await import('../src/sim/combat/moves.ts');
    const sens = 0.0015;
    // no plano, sem mexer no mouse: golpe no meio (o peito), colado ou longe
    for (const d of [0.9, 1.5, 2.4, 8]) expect(pickCut(lockedPitch(0, d, 0), 1)).toBe('ml');
    // alvo bem mais baixo (caído, ladeira) ou mais alto (a cavalo): a mira acompanha
    expect(pickCut(lockedPitch(-0.9, 1.3, 0), 1)).toBe('ll');
    expect(lockedPitch(0.9, 1.5, 0)).toBeGreaterThan(0.4);
    let a = 0;
    for (let i = 0; i < 10; i++) a = lockAimStep(a, -40, sens, false); // mouse para cima
    expect(a).toBeGreaterThan(0.55);
    expect(pickCut(lockedPitch(0, 1.5, a), 1)).toBe('v');
    a = 0;
    for (let i = 0; i < 10; i++) a = lockAimStep(a, 40, sens, false); // para baixo
    expect(pickCut(lockedPitch(0, 1.5, a), 1)).toBe('ll');
    expect(lockAimStep(0, -40, sens, true)).toBeLessThan(0); // eixo invertido
    for (let i = 0; i < 200; i++) a = lockAimStep(a, 100, sens, false);
    expect(a).toBe(LOCK_AIM.min);
  });
  it('travado e sem mexer no mouse, o golpe vai no peito de qualquer classe em guarda, em toda distância de luta', async () => {
    const { lockedPitch } = await import('../src/ui/input.ts');
    const { pickCut } = await import('../src/sim/combat/moves.ts');
    const sim = await Sim.create({ seed: 4, mode: 'sandbox', world: flatWorld() });
    const classes = Object.keys(LOADOUTS);
    const all = classes.map((lo, i) => sim.addKnight({ x: i * 3, y: 0, z: 0 }, 0, lo, lo));
    for (let i = 0; i < 90; i++) sim.step(all.map(() => neutralInput(0)));
    for (const me of all) for (const foe of all) for (const d of [0.95, 1.3, 1.8, 2.4]) {
      const pitch = lockedPitch(foe.body.pos[B.Chest].y - me.body.pos[B.Chest].y, d, 0);
      expect(pickCut(pitch, 1), `${me.name} contra ${foe.name} a ${d} m: ${pitch.toFixed(2)}`).toBe('ml');
    }
    sim.dispose();
  });
});

describe('rótulo da mira: o golpe que o clique solta de verdade', () => {
  it('corte segue os limiares do pickCut; lança e meia-espada estocam; maça é pancada; mordschlag', async () => {
    const { aimLabel, strikeKind, zoneOf } = await import('../src/ui/freecam.ts');
    const { pickCut } = await import('../src/sim/combat/moves.ts');
    const cutWord: Record<string, string> = { v: 'corte vertical', hl: 'corte alto', hr: 'corte alto', ml: 'corte no meio', mr: 'corte no meio', ll: 'corte baixo', lr: 'corte baixo' };
    for (const u of [1.5, 1, 0.75, 0.5, 0, -0.5]) {
      const z = zoneOf(u);
      expect(aimLabel(z.zone, 'cut')).toContain(cutWord[pickCut(z.pitch, 1)]);
    }
    expect(aimLabel('quadril', 'cut')).toBe('quadril · corte no meio');
    expect(strikeKind('spear', 'normal')).toBe('thrust');
    expect(strikeKind('longsword', 'half')).toBe('thrust');
    expect(strikeKind('arming', 'mordschlag')).toBe('mord');
    expect(strikeKind('mace', 'normal')).toBe('blow');
    expect(strikeKind('axe', 'normal')).toBe('cut');
    expect(strikeKind('dagger', 'half')).toBe('cut');
    expect(aimLabel('pescoco', 'thrust')).toBe('pescoço · estocada na garganta');
    expect(aimLabel('acima', 'blow')).toBe('por cima · pancada de cima');
  });
});
