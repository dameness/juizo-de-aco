// Modelo procedural do cavaleiro: camada de pano (gibão, calças, botas), malha e placas por peça equipada.
// Coordenadas no referencial local de cada osso em repouso (Y para cima, frente +Z, lado direito em -X).
import * as THREE from 'three/webgpu';
import { B, BONES } from '../../sim/skeleton.ts';
import type { ArmorItem, Equipment } from '../../sim/knight/equipment.ts';
import { ModelBuilder, box, cylinder, ellipsoid, lathe, type Blend, type Geo, type LatheOpts, type MatId } from './geo.ts';

/** Cores heráldicas (pano) e secundárias (calças) por cavaleiro. */
export const HERALDRY: [number, number][] = [
  [0x6e1111, 0x2a2420], [0x1b2a5e, 0x3a3428], [0x1d4423, 0x2b241c], [0x8f6a14, 0x1a1a1a],
  [0x5c4a1a, 0x1a1a1c], [0xa39b88, 0x2a2a30], [0x46204a, 0x26221e], [0x8a4012, 0x1c1c22],
  [0x2b5a5a, 0x2a241c], [0x5a1a2a, 0x3a3a3a], [0x3a3a14, 0x281c14], [0x7a7a80, 0x401010],
  [0x123c50, 0x2c2c2c], [0x6a3418, 0x1e2a1e], [0x2a1e3a, 0x4a3a20], [0x88281c, 0x18181c],
];

/** Batalha em times: pano e calças de cada time (vermelho, azul). */
export const TEAM_COLORS: [number, number][] = [[0x8a1414, 0x2a2420], [0x183a86, 0x2a2a30]];

export interface KnightLook {
  heraldry: number;
  /** time (-1 = nenhum): troca a heráldica pela cor do time e põe braçadeiras */
  team: number;
  /** tom de pele */
  skin: number;
  beard: boolean;
}

export function lookFor(id: number, team = -1): KnightLook {
  const skins = [0xc08a6a, 0xa87256, 0xd19c7c, 0x8a5a40, 0xb88468];
  return { heraldry: id % HERALDRY.length, team, skin: skins[(id * 7) % skins.length], beard: id % 3 !== 1 };
}

const STEEL = 0xb8bcc2;
const STEEL_DARK = 0x8a8e94;
const MAIL = 0xe2e4e8;
const GAMBESON = 0xb7a582;
const WOOL = 0x3a3338;
const LEATHER = 0x8a6a4a;
const SIDE = { R: -1, L: 1 } as const;

const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Infla uma peça em torno de um pivô (referencial do osso); `w` dosa o quanto cada vértice cresce (0..1). */
function inflate(g: Geo | Geo[], piv: [number, number, number], s: [number, number, number], w: (x: number, y: number, z: number) => number = () => 1): Geo[] {
  return (Array.isArray(g) ? g : [g]).map((x) => {
    const p = x.pos.slice();
    for (let i = 0; i < p.length; i += 3) {
      const k = w(p[i], p[i + 1], p[i + 2]);
      for (let a = 0; a < 3; a++) p[i + a] = piv[a] + (p[i + a] - piv[a]) * (1 + (s[a] - 1) * k);
    }
    return { ...x, pos: p };
  });
}

// silhueta (nível moderado): o quanto cada marca cresce sobre o desenho base
const ARMET_BIG = 1.1, PAULDRON_BIG = 1.2, PLATE_CHEST_WIDE = 1.06;

/** Sobreveste e penacho: o pano usa a textura acolchoada do gibão; ampliar a UV vira o losango numa trama miúda (pano liso de longe). */
const WEAVE = 3.5;
function weave(g: Geo | Geo[]): Geo[] {
  return (Array.isArray(g) ? g : [g]).map((x) => ({ ...x, uv: x.uv.map((v) => v * WEAVE) }));
}

/** Peso que leva vértices de um osso para o vizinho perto da junta (referencial do osso, y=0 na junta de cima). */
const near = (bone: number, a: number, b: number, m: number): Blend => ({ bone, w: (_x, y) => ss(a, b, y) * m });
const SHOULDER_Y = 0.19;
function jointBlends(bone: number): Blend[] {
  switch (bone) {
    case B.Pelvis: return [
      near(B.Abdomen, 0.03, 0.12, 0.5),
      { bone: B.ThighR, w: (x, y) => ss(-0.05, -0.17, y) * ss(0.02, 0.1, -x) * 0.4 },
      { bone: B.ThighL, w: (x, y) => ss(-0.05, -0.17, y) * ss(0.02, 0.1, x) * 0.4 },
    ];
    case B.Abdomen: return [near(B.Pelvis, 0.04, -0.05, 0.5), near(B.Chest, 0.12, 0.22, 0.5)];
    case B.Chest: {
      const sh = (s: number) => (x: number, y: number, z: number) => ss(0.15, 0.05, Math.hypot(x - s * 0.2, y - SHOULDER_Y, z)) * 0.45;
      return [near(B.Abdomen, 0.04, -0.07, 0.5), { bone: B.UpperArmR, w: sh(-1) }, { bone: B.UpperArmL, w: sh(1) }];
    }
    case B.UpperArmR: return [near(B.Chest, -0.03, 0.07, 0.55), near(B.ForearmR, -0.22, -0.31, 0.5)];
    case B.UpperArmL: return [near(B.Chest, -0.03, 0.07, 0.55), near(B.ForearmL, -0.22, -0.31, 0.5)];
    case B.ForearmR: return [near(B.UpperArmR, -0.06, 0.03, 0.5)];
    case B.ForearmL: return [near(B.UpperArmL, -0.06, 0.03, 0.5)];
    case B.ThighR: case B.ThighL: return [near(B.Pelvis, -0.06, 0.04, 0.5), near(bone === B.ThighR ? B.ShinR : B.ShinL, -0.36, -0.47, 0.5)];
    case B.ShinR: return [near(B.ThighR, -0.08, 0.03, 0.5)];
    case B.ShinL: return [near(B.ThighL, -0.08, 0.03, 0.5)];
    case B.Neck: return [near(B.Chest, 0.03, -0.06, 0.5)];
    default: return [];
  }
}

/** Casca dupla (frente e verso) para abas finas: brim, saias. */
function twoSided(profile: [number, number][], o: LatheOpts, thick = 0.004): Geo[] {
  const inner = profile.map(([r, h]) => [Math.max(0, r - thick), h] as [number, number]).reverse();
  return [lathe(profile, o), lathe(inner, o)];
}

export function buildKnightModel(eq: Equipment, look: KnightLook, severed?: ArrayLike<boolean | number>): ModelBuilder {
  const mb = new ModelBuilder();
  const [her, her2] = look.team >= 0 ? TEAM_COLORS[look.team % TEAM_COLORS.length] : HERALDRY[look.heraldry];
  const has = (piece: string) => Object.values(eq.armor).some((a) => a && a.piece === piece);
  const helmet = eq.armor.helmet?.piece ?? null;
  const chest = eq.armor.chest?.piece ?? null;
  const arms = eq.armor.arms?.piece ?? null;
  const gaunt = eq.armor.gauntlets?.piece ?? null;
  const legs = eq.armor.legs?.piece ?? null;
  const plateChest = chest === 'cuirass' || chest === 'gothic';
  const gothic = chest === 'gothic';

  // peça da seção atual: partes presas a uma região onde a peça quebrou não são desenhadas
  let cur: ArmorItem | null = null;
  // camadas macias (pano, malha, couro) dobram nas articulações: os vértices perto da junta
  // seguem os dois ossos, e a emenda entre segmentos some. Placa continua rígida.
  const pieceOf = (i: number) => { let r = -1; for (let j = i; j >= 0; j = BONES[j].parent) if (severed?.[j]) r = j; return r; };
  const add = (mat: MatId, bone: number, g: Geo | Geo[], color: number = 0xffffff, blend?: Blend | Blend[]) => {
    if (cur && (cur.integrity[BONES[bone].region] ?? 1) <= 0) return;
    const bl: Blend[] = blend ? (Array.isArray(blend) ? [...blend] : [blend]) : [];
    if (mat === 'cloth' || mat === 'mail' || mat === 'leather') {
      for (const j of jointBlends(bone)) if (!bl.some((b) => b.bone === j.bone)) bl.push(j);
    }
    const ok = bl.filter((b) => pieceOf(b.bone) === pieceOf(bone));
    // lã do feiticeiro (capuz e manto): mesma trama fina da sobreveste, sem o losango de gibão
    if (mat === 'cloth' && color === WOOL) g = weave(g);
    for (const x of Array.isArray(g) ? g : [g]) mb.add(mat, bone, x, color, ok);
  };
  const addSide = (mat: MatId, boneR: number, boneL: number, make: (s: number) => Geo | Geo[], color = 0xffffff, blend?: (s: number) => Blend | Blend[] | undefined) => {
    for (const [s, bone] of [[-1, boneR], [1, boneL]] as const) add(mat, bone, make(s), color, blend?.(s));
  };

  // ---------------- base: corpo vestido (gibão acolchoado, calças, botas) ----------------
  const torsoCloth = chest === 'brigandine' || look.team >= 0 ? her : GAMBESON;
  add('cloth', B.Pelvis, lathe([[0.15, -0.17], [0.172, -0.1], [0.178, -0.02], [0.17, 0.06], [0.165, 0.11]], { sz: 0.74, backFlat: 0.1 }), torsoCloth);
  add('cloth', B.Abdomen, lathe([[0.164, -0.05], [0.16, 0.04], [0.165, 0.13], [0.18, 0.22]], { sz: 0.72 }), torsoCloth);
  add('cloth', B.Chest, lathe([[0.176, -0.06], [0.19, 0.02], [0.203, 0.1], [0.2, 0.16], [0.172, 0.215], [0.115, 0.245], [0.07, 0.255]], { sz: 0.68, ridge: 0.06, ridgeSharp: 3, backFlat: 0.12 }), torsoCloth);
  // saia do gibão (metades presas às coxas)
  const skirtBlend = (s: number): Blend => ({ bone: s < 0 ? B.ThighR : B.ThighL, w: (_x, y) => ss(-0.06, -0.36, y) * 0.9 });
  if (!plateChest) {
    for (const s of [-1, 1]) {
      const phi0 = s < 0 ? -Math.PI + 0.12 : 0.12, phi1 = s < 0 ? -0.12 : Math.PI - 0.12;
      add('cloth', B.Pelvis, twoSided([[0.205, -0.4], [0.192, -0.25], [0.18, -0.12], [0.176, -0.05]], { sz: 0.8, phi0, phi1, segs: 12 }), torsoCloth, skirtBlend(s));
    }
  }
  // mangas
  addSide('cloth', B.UpperArmR, B.UpperArmL, () => [
    lathe([[0.05, -0.31], [0.055, -0.275], [0.066, -0.2], [0.073, -0.12], [0.072, -0.03], [0.06, 0.05], [0.03, 0.075]], { segs: 14 }),
  ], torsoCloth, (s) => ({ bone: s < 0 ? B.ForearmR : B.ForearmL, w: (_x, y) => ss(-0.24, -0.31, y) * 0.5 }));
  addSide('cloth', B.ForearmR, B.ForearmL, () => [
    lathe([[0.033, -0.25], [0.036, -0.22], [0.045, -0.15], [0.055, -0.08], [0.058, -0.035], [0.052, 0.005], [0.046, 0.03]], { segs: 12, sz: 0.84 }),
    ellipsoid(0.03, 0.034, 0.024, [0, 0.0, -0.036], { ws: 10, hs: 6 }),
  ], torsoCloth);
  // calças e botas
  addSide('cloth', B.ThighR, B.ThighL, () => lathe([[0.062, -0.47], [0.07, -0.43], [0.09, -0.32], [0.101, -0.18], [0.104, -0.07], [0.098, 0.03]], { segs: 14 }), her2);
  addSide('cloth', B.ShinR, B.ShinL, () => [
    lathe([[0.05, -0.3], [0.056, -0.24], [0.067, -0.16], [0.066, -0.09], [0.056, -0.03], [0.058, 0.03]], { segs: 12, sz: 0.92 }),
    ellipsoid(0.04, 0.046, 0.026, [0, -0.005, 0.044], { ws: 10, hs: 6 }),
  ], her2);
  addSide('leather', B.ShinR, B.ShinL, () => lathe([[0.046, -0.42], [0.044, -0.38], [0.049, -0.33], [0.057, -0.27], [0.064, -0.22]], { segs: 12 }), LEATHER);
  addSide('leather', B.FootR, B.FootL, () => [
    ellipsoid(0.043, 0.04, 0.142, [0, -0.038, 0.052], { ws: 14, hs: 8 }),
    cylinder(0.045, 0.048, 0.07, 10, [0, -0.01, -0.005]),
    box(0.07, 0.014, 0.25, [0, -0.072, 0.05]),
  ], LEATHER);
  // cinto
  add('leather', B.Pelvis, lathe([[0.181, 0.035], [0.183, 0.07]], { sz: 0.75 }), 0x3a2a1c);
  add('brass', B.Pelvis, box(0.05, 0.04, 0.012, [0, 0.052, 0.137]), 0xffffff);
  // mãos (punho fechado em volta do cabo, que passa em Z por (0,-0.075,0))
  // mão nua sempre por baixo (aparece se a manopla quebrar)
  addSide('skin', B.HandR, B.HandL, (s) => [
    box(0.062, 0.075, 0.088, [0, -0.078, 0.004]),
    ellipsoid(0.02, 0.03, 0.02, [s * 0.03, -0.055, 0.045]),
    cylinder(0.04, 0.042, 0.05, 8, [0, -0.02, 0]),
  ], look.skin);

  // ---------------- cabeça ----------------
  const closed = (helmet === 'armet' || helmet === 'bascinet') && (eq.armor.helmet!.integrity.head ?? 0) > 0;
  if (!closed) {
    add('skin', B.Head, ellipsoid(0.092, 0.118, 0.102, [0, 0.105, 0.012], { ws: 16, hs: 12 }), look.skin);
    // relevo do rosto: arcada, maçãs, nariz com ponta, queixo, orelhas (sem ele o rosto parece máscara de papelão)
    add('skin', B.Head, [
      box(0.024, 0.05, 0.03, [0, 0.106, 0.112], [-16, 0, 0]),
      ellipsoid(0.019, 0.013, 0.016, [0, 0.084, 0.116]),
      ellipsoid(0.072, 0.015, 0.024, [0, 0.142, 0.098], { ws: 12, hs: 6 }),
      ellipsoid(0.03, 0.024, 0.026, [-0.046, 0.094, 0.084]), ellipsoid(0.03, 0.024, 0.026, [0.046, 0.094, 0.084]),
      ellipsoid(0.052, 0.034, 0.046, [0, 0.036, 0.07], { ws: 12, hs: 8 }),
      ellipsoid(0.012, 0.028, 0.02, [-0.091, 0.108, 0.006]), ellipsoid(0.012, 0.028, 0.02, [0.091, 0.108, 0.006]),
    ], look.skin);
    add('dark', B.Head, [
      ellipsoid(0.016, 0.01, 0.01, [-0.034, 0.126, 0.099]), ellipsoid(0.016, 0.01, 0.01, [0.034, 0.126, 0.099]),
      box(0.034, 0.005, 0.006, [0, 0.061, 0.106]),
    ]);
    if (look.beard) add('cloth', B.Head, [
      ellipsoid(0.075, 0.06, 0.055, [0, 0.045, 0.07], { ws: 12, hs: 8 }),
      ellipsoid(0.04, 0.01, 0.015, [0, 0.07, 0.106], { ws: 10, hs: 6 }),
    ], 0x47321f);
    add('skin', B.Neck, cylinder(0.055, 0.058, 0.13, 10, [0, 0.04, 0.005]), look.skin);
  } else {
    add('dark', B.Head, ellipsoid(0.112, 0.13, 0.118, [0, 0.1, 0.012], { ws: 14, hs: 10 }));
    add('cloth', B.Neck, cylinder(0.06, 0.062, 0.13, 10, [0, 0.04, 0.005]), GAMBESON);
  }
  if (!helmet) {
    // capuz acolchoado (coifa de armar)
    add('cloth', B.Head, lathe([[0.1, 0.02], [0.112, 0.08], [0.116, 0.15], [0.1, 0.21], [0.06, 0.245], [0.0, 0.255]], { sz: 1.06, offset: [0, 0, 0.006], phi0: 0.95, phi1: Math.PI * 2 - 0.95 }), GAMBESON);
    add('cloth', B.Head, lathe([[0.116, 0.15], [0.1, 0.21], [0.06, 0.245], [0.0, 0.255]], { sz: 1.06, offset: [0, 0, 0.006] }), GAMBESON);
  }

  // ---------------- elmos ----------------
  cur = eq.armor.helmet;
  if (helmet === 'coif') {
    const o = { sz: 1.06, offset: [0, 0, 0.006] as [number, number, number] };
    add('mail', B.Head, lathe([[0.108, -0.02], [0.118, 0.06], [0.122, 0.15], [0.104, 0.215], [0.062, 0.25], [0.0, 0.262]], { ...o, phi0: 0.85, phi1: Math.PI * 2 - 0.85 }), MAIL);
    add('mail', B.Head, lathe([[0.122, 0.15], [0.104, 0.215], [0.062, 0.25], [0.0, 0.262]], o), MAIL);
    add('mail', B.Neck, lathe([[0.22, -0.1], [0.19, -0.04], [0.12, 0.03], [0.09, 0.09]], { sz: 0.82 }), MAIL);
  }
  if (helmet === 'hood') {
    // capuz fundo de lã negra: bico atrás, boca larga que deixa o rosto na sombra, capa curta nos ombros
    const o = { sz: 1.12, offset: [0, 0, -0.004] as [number, number, number] };
    add('cloth', B.Head, lathe([[0.122, -0.04], [0.13, 0.04], [0.136, 0.13], [0.124, 0.2], [0.09, 0.25], [0.04, 0.278], [0.0, 0.284]], { ...o, phi0: 0.62, phi1: Math.PI * 2 - 0.62 }), WOOL);
    add('cloth', B.Head, lathe([[0.136, 0.13], [0.124, 0.2], [0.09, 0.25], [0.04, 0.278], [0.0, 0.284]], { ...o, phi0: -0.7, phi1: 0.7 }), WOOL);
    // aba da boca do capuz, avançando sobre a testa
    add('cloth', B.Head, twoSided([[0.15, 0.13], [0.142, 0.2], [0.11, 0.25]], { sz: 1.18, offset: [0, 0, 0.02], phi0: -0.75, phi1: 0.75, segs: 10 }), WOOL);
    // bico caído nas costas
    add('cloth', B.Head, ellipsoid(0.05, 0.09, 0.05, [0, 0.19, -0.125], { rot: [-38, 0, 0], ws: 10, hs: 8 }), WOOL);
    // capa curta (gola) sobre os ombros
    add('cloth', B.Neck, twoSided([[0.27, -0.13], [0.24, -0.07], [0.17, 0.0], [0.12, 0.06], [0.1, 0.1]], { sz: 0.82 }), WOOL);
  }
  if (helmet === 'kettle') {
    add('mail', B.Head, lathe([[0.106, -0.02], [0.116, 0.06], [0.12, 0.12]], { sz: 1.06, offset: [0, 0, 0.006], phi0: 0.85, phi1: Math.PI * 2 - 0.85 }), MAIL);
    add('mail', B.Neck, lathe([[0.215, -0.1], [0.185, -0.04], [0.12, 0.03], [0.09, 0.09]], { sz: 0.82 }), MAIL);
    add('plate', B.Head, lathe([[0.124, 0.115], [0.13, 0.15], [0.118, 0.21], [0.075, 0.262], [0.012, 0.282], [0, 0.283]], { sz: 1.04 }), STEEL);
    // aba larga (~15% maior): o chapéu de ferro lido de longe
    add('plate', B.Head, twoSided([[0.27, 0.066], [0.242, 0.083], [0.158, 0.111], [0.126, 0.12]], { sz: 1.0 }), STEEL);
    add('leather', B.Head, lathe([[0.127, 0.118], [0.129, 0.135]], { sz: 1.04 }), 0x3a2a1c);
  }
  if (helmet === 'bascinet') {
    // calota com a ponta um pouco mais alta
    add('plate', B.Head, lathe([[0.114, -0.03], [0.126, 0.04], [0.131, 0.11], [0.122, 0.17], [0.095, 0.228], [0.05, 0.285], [0.008, 0.322], [0, 0.325]], { sz: 1.08, offset: [0, 0, -0.012], ridge: 0.04 }), STEEL);
    // visor de focinho (cão)
    add('plate', B.Head, lathe([[0.125, 0.04], [0.112, 0.09], [0.072, 0.145], [0.03, 0.18], [0, 0.192]], { axis: 'z', sx: 1.0, sz: 0.95, phi0: -2.2, phi1: 2.2, offset: [0, 0.085, 0.02] }), STEEL);
    add('dark', B.Head, [box(0.05, 0.01, 0.06, [-0.036, 0.126, 0.125], [0, -14, 0]), box(0.05, 0.01, 0.06, [0.036, 0.126, 0.125], [0, 14, 0])]);
    add('brass', B.Head, [ellipsoid(0.012, 0.012, 0.008, [-0.118, 0.1, 0.03], { rot: [0, 90, 0] }), ellipsoid(0.012, 0.012, 0.008, [0.118, 0.1, 0.03], { rot: [0, 90, 0] })]);
    // aventail (camal de malha)
    add('mail', B.Neck, lathe([[0.23, -0.1], [0.2, -0.04], [0.14, 0.04], [0.118, 0.1]], { sz: 0.88 }), MAIL);
    // tufo curto na cor do brasão/time, saindo da nuca da calota
    const tufts: Geo[] = [];
    for (let i = 0; i < 3; i++) {
      const t = i / 2;
      tufts.push(ellipsoid(0.026 * (1 - 0.25 * t), 0.04, 0.034, [0, 0.235 - 0.06 * t, -0.13 - 0.03 * t], { ws: 10, hs: 6, rot: [-25 - 30 * t, 0, 0] }));
    }
    add('cloth', B.Head, weave(tufts), her);
  }
  if (helmet === 'armet') {
    // armet um pouco maior que a cabeça: elmo fechado lido de longe
    const big = (g: Geo | Geo[]) => inflate(g, [0, 0.1, 0], [ARMET_BIG, ARMET_BIG, ARMET_BIG]);
    add('plate', B.Head, big(lathe([[0.11, -0.045], [0.124, 0.02], [0.132, 0.09], [0.127, 0.16], [0.102, 0.222], [0.055, 0.258], [0.008, 0.268], [0, 0.268]], { sz: 1.08, offset: [0, 0, -0.004] })), STEEL);
    // crista
    add('plate', B.Head, big(box(0.008, 0.022, 0.2, [0, 0.262, -0.01], [0, 0, 0])), STEEL);
    // visor superior e bavier (fenda entre eles)
    add('plate', B.Head, big(lathe([[0.142, 0.113], [0.145, 0.14], [0.136, 0.172]], { sz: 1.1, phi0: -1.35, phi1: 1.35, ridge: 0.08, ridgeSharp: 10, offset: [0, 0, -0.004] })), STEEL);
    add('plate', B.Head, big(lathe([[0.1, -0.055], [0.124, -0.01], [0.142, 0.05], [0.146, 0.1]], { sz: 1.12, phi0: -1.7, phi1: 1.7, ridge: 0.16, ridgeSharp: 8, offset: [0, 0, -0.004] })), STEEL);
    add('dark', B.Head, big(lathe([[0.138, 0.098], [0.14, 0.116]], { sz: 1.1, phi0: -1.2, phi1: 1.2, offset: [0, 0, -0.004] })));
    add('brass', B.Head, big([ellipsoid(0.014, 0.014, 0.008, [-0.136, 0.1, 0.01], { rot: [0, 90, 0] }), ellipsoid(0.014, 0.014, 0.008, [0.136, 0.1, 0.01], { rot: [0, 90, 0] })]));
    // penacho na cor do brasão/time: tufos ao longo da crista, caindo para trás
    const top = 0.1 + 0.17 * ARMET_BIG, tufts: Geo[] = [];
    for (let i = 0; i < 7; i++) {
      const t = i / 6, z = 0.06 - t * 0.26, y = top + 0.05 * Math.sin(t * Math.PI * 0.8) - 0.09 * t * t;
      tufts.push(ellipsoid(0.03 * (1 - 0.3 * t), 0.045, 0.05, [0, y, z], { ws: 10, hs: 6, rot: [-30 - 60 * t, 0, 0] }));
    }
    add('cloth', B.Head, weave(tufts), her);
  }

  // ---------------- tronco ----------------
  cur = eq.armor.chest;
  if (chest === 'hauberk') {
    add('mail', B.Pelvis, lathe([[0.184, -0.15], [0.186, -0.04], [0.178, 0.06], [0.173, 0.12]], { sz: 0.76 }), MAIL);
    add('mail', B.Abdomen, lathe([[0.173, -0.04], [0.168, 0.05], [0.173, 0.14], [0.188, 0.22]], { sz: 0.74 }), MAIL);
    add('mail', B.Chest, lathe([[0.184, -0.06], [0.198, 0.02], [0.211, 0.1], [0.208, 0.16], [0.18, 0.215], [0.122, 0.248], [0.075, 0.258]], { sz: 0.69, ridge: 0.05, ridgeSharp: 3, backFlat: 0.1 }), MAIL);
    for (const s of [-1, 1]) {
      const phi0 = s < 0 ? -Math.PI + 0.1 : 0.1, phi1 = s < 0 ? -0.1 : Math.PI - 0.1;
      add('mail', B.Pelvis, twoSided([[0.214, -0.44], [0.2, -0.28], [0.189, -0.14], [0.185, -0.06]], { sz: 0.82, phi0, phi1, segs: 12 }), MAIL, skirtBlend(s));
    }
    addSide('mail', B.UpperArmR, B.UpperArmL, () => lathe([[0.064, -0.24], [0.072, -0.17], [0.079, -0.07], [0.08, -0.02], [0.068, 0.05], [0.035, 0.08]], { segs: 14 }), MAIL);
    // sobreveste (tabardo) com a cor heráldica
    add('cloth', B.Chest, weave(lathe([[0.19, -0.06], [0.204, 0.02], [0.217, 0.1], [0.212, 0.16], [0.182, 0.215]], { sz: 0.71, ridge: 0.05, ridgeSharp: 3, backFlat: 0.1 })), her);
    add('cloth', B.Abdomen, weave(lathe([[0.18, -0.04], [0.175, 0.05], [0.18, 0.14], [0.194, 0.22]], { sz: 0.76 })), her);
    add('cloth', B.Pelvis, weave(lathe([[0.19, -0.06], [0.19, -0.02], [0.184, 0.06], [0.18, 0.12]], { sz: 0.78 })), her);
    for (const s of [-1, 1]) {
      const phi0 = s < 0 ? -Math.PI + 0.2 : 0.2, phi1 = s < 0 ? -0.2 : Math.PI - 0.2;
      // sobreveste até o joelho, abrindo um pouco: a cota de malha lida de longe pela cor
      add('cloth', B.Pelvis, weave(twoSided([[0.255, -0.58], [0.236, -0.44], [0.214, -0.3], [0.199, -0.14], [0.192, -0.05]], { sz: 0.84, phi0, phi1, segs: 12 })), her, skirtBlend(s));
    }
    add('leather', B.Pelvis, lathe([[0.199, 0.02], [0.2, 0.055]], { sz: 0.8 }), 0x2a1c12);
  }
  if (chest === 'robe') {
    // manto de lã negra até a canela, mangas largas, cordão no cinto
    add('cloth', B.Chest, lathe([[0.19, -0.06], [0.203, 0.02], [0.216, 0.1], [0.212, 0.16], [0.182, 0.215], [0.124, 0.248], [0.078, 0.26]], { sz: 0.71, ridge: 0.04, ridgeSharp: 3, backFlat: 0.1 }), WOOL);
    add('cloth', B.Abdomen, lathe([[0.18, -0.04], [0.175, 0.05], [0.18, 0.14], [0.194, 0.22]], { sz: 0.76 }), WOOL);
    add('cloth', B.Pelvis, lathe([[0.2, -0.16], [0.194, -0.06], [0.186, 0.06], [0.18, 0.12]], { sz: 0.78 }), WOOL);
    for (const s of [-1, 1]) {
      const phi0 = s < 0 ? -Math.PI + 0.05 : 0.05, phi1 = s < 0 ? -0.05 : Math.PI - 0.05;
      // abaixo do joelho a barra também segue a canela: perna dobrada não sai pela frente do manto
      const shin: Blend = { bone: s < 0 ? B.ShinR : B.ShinL, w: (_x, y) => ss(-0.48, -0.66, y) * 0.6 };
      add('cloth', B.Pelvis, twoSided([[0.3, -0.8], [0.27, -0.6], [0.24, -0.4], [0.215, -0.22], [0.2, -0.1]], { sz: 0.86, phi0, phi1, segs: 14 }), WOOL, [skirtBlend(s), shin]);
    }
    addSide('cloth', B.UpperArmR, B.UpperArmL, () => lathe([[0.082, -0.27], [0.084, -0.17], [0.082, -0.07], [0.076, -0.01], [0.062, 0.05], [0.035, 0.08]], { segs: 14 }), WOOL,
      (s) => ({ bone: s < 0 ? B.ForearmR : B.ForearmL, w: (_x, y) => ss(-0.2, -0.27, y) * 0.5 }));
    addSide('cloth', B.ForearmR, B.ForearmL, () => twoSided([[0.115, -0.2], [0.095, -0.13], [0.076, -0.04], [0.07, 0.02]], { segs: 14, sz: 0.9 }), WOOL);
    add('leather', B.Pelvis, lathe([[0.202, 0.02], [0.204, 0.042]], { sz: 0.8 }), 0x4a3a22);
    add('cloth', B.Pelvis, [cylinder(0.008, 0.006, 0.3, 6, [0.06, -0.12, 0.15]), ellipsoid(0.018, 0.024, 0.018, [0.06, -0.28, 0.15])], 0x4a3a22);
  }
  if (chest === 'brigandine') {
    // placas cobertas de pano (cor heráldica) com rebites
    add('cloth', B.Chest, lathe([[0.188, -0.07], [0.202, 0.02], [0.215, 0.1], [0.21, 0.16], [0.18, 0.212], [0.125, 0.24]], { sz: 0.72, ridge: 0.08, ridgeSharp: 3, backFlat: 0.12 }), her);
    add('cloth', B.Abdomen, lathe([[0.18, -0.05], [0.176, 0.05], [0.182, 0.14], [0.196, 0.2]], { sz: 0.76, ridge: 0.06 }), her);
    add('cloth', B.Pelvis, lathe([[0.2, -0.13], [0.192, -0.04], [0.184, 0.06], [0.18, 0.1]], { sz: 0.8 }), her);
    const rivets: Geo[] = [];
    for (let row = 0; row < 5; row++) for (let k = -4; k <= 4; k++) {
      const a = k * 0.28, y = -0.04 + row * 0.055;
      const r = 0.2 + (row === 2 ? 0.015 : 0) + 0.008;
      rivets.push(ellipsoid(0.008, 0.008, 0.005, [Math.sin(a) * r, y, Math.cos(a) * r * 0.74 + (k === 0 ? 0.012 : 0)], { ws: 6, hs: 4, rot: [0, (a * 180) / Math.PI, 0] }));
    }
    add('brass', B.Chest, rivets);
    // ombreiras de couro por cima da manga: brigantina lida de longe (some junto com o peito)
    if ((eq.armor.chest!.integrity.torso ?? 0) > 0) {
      addSide('leather', B.UpperArmR, B.UpperArmL, (s) => [
        ellipsoid(0.1, 0.086, 0.106, [s * 0.01, -0.005, 0], { theta1: Math.PI * 0.55, ws: 16, hs: 7 }),
        lathe([[0.094, -0.065], [0.1, -0.03], [0.098, -0.015]], { phi0: s < 0 ? -Math.PI : -0.3, phi1: s < 0 ? 0.3 : Math.PI, segs: 12, offset: [s * 0.008, 0, 0] }),
      ], 0x6a4a32);
    }
    for (const s of [-1, 1]) {
      const phi0 = s < 0 ? -Math.PI + 0.12 : 0.12, phi1 = s < 0 ? -0.12 : Math.PI - 0.12;
      add('mail', B.Pelvis, twoSided([[0.212, -0.38], [0.2, -0.25], [0.19, -0.13]], { sz: 0.82, phi0, phi1, segs: 12 }), MAIL, skirtBlend(s));
    }
  }
  if (plateChest) {
    const f = gothic ? 1.02 : 1;
    // peito e gorjal um pouco mais largos (ombros de placa lidos de longe)
    const wide = (g: Geo | Geo[]) => inflate(g, [0, 0.08, 0], [PLATE_CHEST_WIDE, 1, PLATE_CHEST_WIDE]);
    // peito (com quilha) e costas
    add('plate', B.Chest, wide(lathe([[0.183, -0.085], [0.196, -0.076], [0.198, -0.04], [0.212 * f, 0.03], [0.222 * f, 0.1], [0.216, 0.16], [0.188, 0.21], [0.142, 0.24], [0.13, 0.247]], {
      sz: 0.7, ridge: gothic ? 0.13 : 0.1, ridgeSharp: gothic ? 10 : 5, backFlat: 0.15, segs: 32,
    })), STEEL);
    // placarte (sobe por baixo do peito)
    add('plate', B.Abdomen, lathe([[0.18, -0.045], [0.188, -0.03], [0.186, 0.04], [0.194, 0.11], [0.198, 0.16]], { sz: 0.76, ridge: gothic ? 0.14 : 0.08, ridgeSharp: 8, backFlat: 0.15, segs: 28 }), STEEL);
    // fraldão: lâminas
    for (let k = 0; k < 3; k++) {
      const y0 = 0.05 - k * 0.055, r = 0.187 + k * 0.011;
      add('plate', B.Pelvis, lathe([[r - 0.006, y0 - 0.06], [r + 0.004, y0 - 0.055], [r, y0]], { sz: 0.78, backFlat: 0.1, segs: 28 }), STEEL);
    }
    // escarcelas (sobre as coxas)
    addSide('plate', B.ThighR, B.ThighL, (s) => lathe([[0.13, -0.2], [0.124, -0.12], [0.118, -0.04], [0.11, 0.0]], {
      phi0: s < 0 ? -1.5 : -0.7, phi1: s < 0 ? 0.7 : 1.5, offset: [0, 0.01, 0.005], segs: 12,
    }), STEEL);
    // gorjal
    add('plate', B.Neck, wide(lathe([[0.165, -0.07], [0.148, -0.055], [0.1, -0.02], [0.078, 0.02], [0.074, 0.075], [0.07, 0.085]], { sz: 0.92, segs: 24 })), STEEL);
    if (gothic) {
      // caneluras
      for (let k = -2; k <= 2; k++) if (k !== 0) {
        const a = k * 0.22;
        add('plate', B.Chest, wide(box(0.006, 0.18, 0.006, [Math.sin(a) * 0.205, 0.08, Math.cos(a) * 0.205 * 0.7 + 0.025], [0, (a * 180) / Math.PI, 0])), STEEL);
      }
    }
    // sobreveste curta por cima da placa: painel no peito e abas na frente e atrás, na cor do brasão/time
    const tw = 0.75, c = PLATE_CHEST_WIDE;
    add('cloth', B.Chest, weave(twoSided([[0.226 * c, -0.07], [0.236 * c, 0.03], [0.244 * c, 0.1], [0.236 * c, 0.16]], { sz: 0.72, ridge: 0.1, ridgeSharp: 5, phi0: -tw, phi1: tw, segs: 16 })), her);
    add('cloth', B.Abdomen, weave(twoSided([[0.205, -0.05], [0.208, 0.05], [0.214, 0.16]], { sz: 0.8, ridge: 0.08, ridgeSharp: 8, phi0: -tw * 0.8, phi1: tw * 0.8, segs: 14 })), her);
    // abas da frente e de trás, cada uma em duas metades presas às coxas (abrem com o passo, sem atravessar a perna)
    const fw = tw * 0.7;
    for (const ph of [0, Math.PI]) for (const s of [-1, 1]) {
      const right = s < 0 === (ph === 0);
      const phi0 = right ? ph - fw : ph, phi1 = right ? ph : ph + fw;
      add('cloth', B.Pelvis, weave(twoSided([[0.26, -0.5], [0.23, -0.3], [0.21, -0.1], [0.2, 0.06]], { sz: 0.82, phi0, phi1, segs: 6 })), her, skirtBlend(s));
    }
    // faixa heráldica na cintura (legibilidade)
    add('cloth', B.Abdomen, lathe([[0.2, -0.045], [0.205, -0.01], [0.2, 0.02]], { sz: 0.8 }), her);
    add('cloth', B.Abdomen, box(0.05, 0.2, 0.01, [0.13, -0.11, 0.12], [8, -40, 6]), her);
  }

  // ---------------- braços ----------------
  cur = arms === 'mailsleeves' ? eq.armor.arms : eq.armor.chest;
  if (arms === 'mailsleeves' || chest === 'hauberk') {
    addSide('mail', B.ForearmR, B.ForearmL, () => lathe([[0.039, -0.24], [0.043, -0.2], [0.053, -0.13], [0.063, -0.06], [0.066, -0.01], [0.058, 0.035]], { segs: 12, sz: 0.86 }), MAIL);
  }
  cur = eq.armor.arms;
  if (arms === 'mailsleeves' && chest !== 'hauberk') {
    addSide('mail', B.UpperArmR, B.UpperArmL, () => lathe([[0.056, -0.3], [0.063, -0.25], [0.075, -0.14], [0.079, -0.03], [0.066, 0.05], [0.034, 0.078]], { segs: 14 }), MAIL);
  }
  if (arms === 'vambraces') {
    const big = gothic ? 1.12 : 1;
    // espaldar maior que o braço: ombro de placa lido de longe (só o domo e as lâminas crescem, o braçal não)
    addSide('plate', B.UpperArmR, B.UpperArmL, (s) => inflate([
      // espaldar (domo + lâminas)
      ellipsoid(0.112 * big, 0.098 * big, 0.118 * big, [s * 0.012, 0.0, 0], { theta1: Math.PI * 0.55, ws: 18, hs: 8 }),
      lathe([[0.104 * big, -0.07], [0.11 * big, -0.03], [0.108 * big, -0.015]], { phi0: s < 0 ? -Math.PI : -0.3, phi1: s < 0 ? 0.3 : Math.PI, segs: 14, offset: [s * 0.01, 0, 0] }),
      lathe([[0.094, -0.11], [0.1, -0.075], [0.098, -0.062]], { phi0: s < 0 ? -Math.PI : -0.3, phi1: s < 0 ? 0.3 : Math.PI, segs: 14, offset: [s * 0.008, 0, 0] }),
      // braçal superior
      lathe([[0.064, -0.27], [0.07, -0.26], [0.077, -0.19], [0.083, -0.1]], { segs: 16 }),
    ], [0, -0.03, 0], [PAULDRON_BIG, PAULDRON_BIG, PAULDRON_BIG], (_x, y) => ss(-0.17, -0.06, y)), STEEL);
    addSide('plate', B.ForearmR, B.ForearmL, (s) => [
      // cotoveleira com asa
      ellipsoid(0.07, 0.078, 0.066, [0, 0.0, -0.032], { phi0: Math.PI * 0.5, phiLen: Math.PI, ws: 12, hs: 8 }),
      ellipsoid(0.026, 0.036, 0.024, [0, 0.0, -0.088], { ws: 8, hs: 6 }),
      lathe([[0.0, 0.0], [0.05, 0.004], [0.062, 0.0]], { axis: 'x', segs: 14, offset: [s * 0.064, -0.0, -0.02] }),
      lathe([[0.062, 0.0], [0.05, -0.004], [0.0, 0.0]], { axis: 'x', segs: 14, offset: [s * 0.064, -0.0, -0.02] }),
      // antebraço
      lathe([[0.046, -0.225], [0.05, -0.215], [0.054, -0.17], [0.063, -0.1], [0.068, -0.05], [0.066, -0.035]], { segs: 16, sz: 0.9 }),
    ], STEEL);
  }
  cur = eq.armor.gauntlets;
  if (gaunt === 'gauntlets') {
    addSide('plate', B.HandR, B.HandL, (s) => [
      lathe([[0.046, -0.035], [0.05, -0.01], [0.062, 0.035], [0.067, 0.052]], { segs: 14 }),
      box(0.07, 0.082, 0.096, [0, -0.08, 0.004]),
      box(0.074, 0.03, 0.1, [0, -0.115, 0.004]),
      ellipsoid(0.022, 0.034, 0.024, [s * 0.034, -0.058, 0.048]),
    ], STEEL);
  }
  if (gaunt === 'mailmitts') {
    addSide('mail', B.HandR, B.HandL, (s) => [
      box(0.068, 0.082, 0.094, [0, -0.078, 0.004]),
      ellipsoid(0.022, 0.032, 0.022, [s * 0.032, -0.056, 0.046]),
      cylinder(0.044, 0.048, 0.06, 10, [0, -0.02, 0]),
    ], STEEL_DARK);
  }

  // ---------------- pernas ----------------
  cur = eq.armor.legs;
  if (legs === 'chausses') {
    addSide('mail', B.ThighR, B.ThighL, () => lathe([[0.068, -0.47], [0.076, -0.43], [0.096, -0.31], [0.108, -0.17], [0.11, -0.07], [0.106, 0.0]], { segs: 14 }), MAIL);
    addSide('mail', B.ShinR, B.ShinL, () => [
      lathe([[0.047, -0.42], [0.048, -0.38], [0.058, -0.3], [0.073, -0.17], [0.071, -0.09], [0.06, -0.03], [0.064, 0.03]], { segs: 12, sz: 0.92 }),
      ellipsoid(0.044, 0.05, 0.028, [0, -0.005, 0.046], { ws: 10, hs: 6 }),
    ], MAIL);
    addSide('mail', B.FootR, B.FootL, () => ellipsoid(0.047, 0.044, 0.146, [0, -0.036, 0.052], { theta1: Math.PI * 0.6, ws: 14, hs: 6 }), MAIL);
  }
  if (legs === 'greaves') {
    addSide('plate', B.ThighR, B.ThighL, (s) => lathe([[0.084, -0.43], [0.092, -0.42], [0.103, -0.32], [0.118, -0.16], [0.122, -0.06], [0.118, -0.04]], {
      phi0: s < 0 ? -2.3 : -1.9, phi1: s < 0 ? 1.9 : 2.3, segs: 16,
    }), STEEL);
    addSide('plate', B.ShinR, B.ShinL, (s) => [
      // joelheira com asa
      ellipsoid(0.076, 0.086, 0.06, [0, -0.005, 0.054], { phi0: -Math.PI * 0.5, phiLen: Math.PI, ws: 12, hs: 8 }),
      ellipsoid(0.03, 0.04, 0.026, [0, -0.005, 0.1], { ws: 8, hs: 6 }),
      lathe([[0.0, 0.0], [0.055, 0.004], [0.066, 0.0]], { axis: 'x', segs: 14, offset: [s * 0.072, -0.0, 0.035] }),
      lathe([[0.066, 0.0], [0.055, -0.004], [0.0, 0.0]], { axis: 'x', segs: 14, offset: [s * 0.072, -0.0, 0.035] }),
      // greva
      lathe([[0.052, -0.4], [0.056, -0.39], [0.059, -0.33], [0.075, -0.22], [0.083, -0.14], [0.078, -0.07], [0.074, -0.045], [0.076, -0.035]], { segs: 18, ridge: 0.06 }),
    ], STEEL);
    addSide('plate', B.FootR, B.FootL, () => [
      // sola de placa longa e estreita, em lâminas, com bico
      ellipsoid(0.048, 0.046, 0.17, [0, -0.034, 0.062], { theta1: Math.PI * 0.53, ws: 16, hs: 7 }),
      ellipsoid(0.05, 0.048, 0.07, [0, -0.032, 0.03], { theta1: Math.PI * 0.5, ws: 14, hs: 5 }),
      ellipsoid(0.05, 0.047, 0.05, [0, -0.033, 0.1], { theta1: Math.PI * 0.5, ws: 14, hs: 5 }),
      ellipsoid(0.026, 0.026, 0.065, [0, -0.054, 0.215], { ws: 10, hs: 6 }),
      lathe([[0.048, -0.012], [0.051, 0.0]], { segs: 12, sz: 1.2, offset: [0, -0.01, 0.0] }),
    ], STEEL);
  }
  cur = null;
  if (look.team >= 0) {
    // braçadeiras do time por cima de qualquer braço (pano, malha ou placa): quem é quem no meio da briga
    addSide('cloth', B.UpperArmR, B.UpperArmL, () => lathe([[0.088, -0.225], [0.093, -0.212], [0.094, -0.17], [0.089, -0.158]], { segs: 16 }), her);
  }
  void has;
  return mb;
}

/** Geo com normais calculadas (peças feitas à mão). */
function withNormals(pos: number[], idx: number[], uv: number[]): Geo {
  const tmp = new THREE.BufferGeometry();
  tmp.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  tmp.setIndex(idx);
  tmp.computeVertexNormals();
  const nrm = Array.from(tmp.getAttribute('normal').array as Float32Array);
  tmp.dispose();
  return { pos, nrm, uv, idx };
}

/** Lâmina losangular de z0 a z0+len (gume em -Y), perfil de folha opcional (largura máxima no meio). */
function leafBlade(gy: number, z0: number, len: number, width: number, thick: number, leaf: boolean): Geo {
  const segs = 12;
  const pos: number[] = [], idx: number[] = [], uv: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = z0 + t * len;
    const w = (width / 2) * (leaf ? Math.sin(Math.PI * Math.min(1, 0.15 + t * 0.95)) * (1 - t * 0.25) + 0.02 * (1 - t) : 1 - t);
    const th = thick * (1 - t * 0.7);
    pos.push(0, gy - w, z, th, gy, z, 0, gy + w, z, -th, gy, z);
    uv.push(0, z, 0.5, z, 1, z, 1.5, z);
  }
  for (let i = 0; i < segs; i++) for (let k = 0; k < 4; k++) {
    const a = i * 4 + k, b = i * 4 + ((k + 1) % 4), c = a + 4, d = b + 4;
    idx.push(a, c, b, b, c, d);
  }
  return withNormals(pos, idx, uv);
}

/** Lâmina de machado barbado: cunha do olho (no cabo) até o gume curvo em -Y. */
function axeBlade(gy: number, zTop: number): Geo {
  const n = 10;
  const pos: number[] = [], idx: number[] = [], uv: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    // lado do cabo: olho curto no alto; gume: de baixo (barba) até acima do olho, curvo
    const zi = zTop - 0.085 + t * 0.075;
    const ang = -0.9 + t * 1.55;
    const zo = zTop - 0.11 + Math.sin(ang) * 0.13;
    const depth = 0.2 + Math.cos(ang) * 0.035 - (1 - t) * 0.02;
    const th = 0.011;
    pos.push(th, gy - 0.02, zi, -th, gy - 0.02, zi, 0, gy - depth, zo);
    uv.push(0, zi, 1, zi, 0.5, zo);
  }
  for (let i = 0; i < n; i++) {
    const a = i * 3, b = a + 3;
    idx.push(a, a + 2, b, b, a + 2, b + 2); // face +X
    idx.push(a + 1, b + 1, a + 2, b + 1, b + 2, a + 2); // face -X
    idx.push(a, b, a + 1, a + 1, b, b + 1); // costas (no cabo)
  }
  idx.push(0, 1, 2); idx.push(n * 3, n * 3 + 2, n * 3 + 1);
  return withNormals(pos, idx, uv);
}

/** Armas de haste (machado, maça, lança): cabo de madeira escura e cabeça de aço. */
function buildPolearmGeometry(def: { bladeLength: number; gripLength: number; head?: string; headFrom?: number }) {
  const steel: Geo[] = [], wood: Geo[] = [];
  const gy = -0.075;
  const bl = def.bladeLength, gl = def.gripLength, hf = def.headFrom ?? 0.8;
  const zBot = 0.045 - gl, zHead = 0.07 + hf * bl, zTop = 0.07 + bl;
  const r = def.head === 'mace' ? 0.015 : 0.017;
  const zEnd = def.head === 'spear' ? zHead + 0.02 : zTop - 0.01;
  wood.push(cylinder(r, r * 0.92, zEnd - zBot, 10, [0, gy, (zEnd + zBot) / 2], [90, 0, 0]));
  // ponteira de ferro no pé do cabo
  steel.push(cylinder(r * 1.15, r * 1.1, 0.05, 10, [0, gy, zBot + 0.02], [90, 0, 0]));
  if (def.head === 'axe') {
    steel.push(axeBlade(gy, zTop));
    // olho do machado e o pequeno espigão de trás
    steel.push(box(0.03, 0.05, 0.09, [0, gy + 0.004, zTop - 0.045]));
    steel.push(box(0.016, 0.03, 0.028, [0, gy + 0.035, zTop - 0.045]));
    // tiras de ferro no cabo abaixo da cabeça
    steel.push(box(0.04, 0.012, 0.16, [0, gy + r * 0.9, zTop - 0.16]), box(0.04, 0.012, 0.16, [0, gy - r * 0.9, zTop - 0.16]));
  } else if (def.head === 'mace') {
    const zc = (zHead + zTop) / 2, hl = zTop - zHead;
    steel.push(ellipsoid(0.03, 0.03, hl * 0.5, [0, gy, zc]));
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * 360, ar = (a * Math.PI) / 180, rr = 0.038;
      steel.push(box(0.006, 0.05, hl * 0.86, [-Math.sin(ar) * rr, gy + Math.cos(ar) * rr, zc], [0, 0, a]));
    }
    steel.push(lathe([[0.0, -0.02], [0.022, -0.012], [0.016, 0.01], [0.0, 0.03]], { axis: 'z', segs: 10, offset: [0, gy, zTop] }));
    // empunhadura de couro e rodela de mão
    steel.push(lathe([[0.0, -0.006], [0.03, -0.004], [0.032, 0.0], [0.03, 0.004], [0.0, 0.006]], { axis: 'z', segs: 12, offset: [0, gy, 0.06] }));
  } else {
    // lança: alvado, asas e ponta de folha
    steel.push(cylinder(r * 1.25, r * 0.95, 0.12, 10, [0, gy, zHead - 0.03], [90, 0, 0]));
    steel.push(box(0.012, 0.11, 0.02, [0, gy, zHead + 0.03]));
    steel.push(leafBlade(gy, zHead + 0.02, zTop - zHead - 0.02, 0.07, 0.012, true));
  }
  return { steel, grip: wood };
}

/** Espada no referencial da mão: cabo em Z passando por (0,-0.075,0); lâmina a partir de z=0.07 do punho. */
export function buildSwordGeometry(def: { bladeLength: number; bladeWidth: number; gripLength: number; guardWidth: number; head?: string; headFrom?: number }, kind: string) {
  if (def.head) return buildPolearmGeometry(def);
  const steel: Geo[] = [], grip: Geo[] = [];
  const gy = -0.075;
  const bl = def.bladeLength, bw = def.bladeWidth;
  // lâmina losangular afinando até a ponta
  const segs = 14;
  const pos: number[] = [], idx: number[] = [], uv: number[] = [];
  const thick = kind === 'dagger' ? 0.011 : 0.0075;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const z = 0.07 + t * bl;
    const w = (bw / 2) * (t < 0.82 ? 1 - t * 0.38 : (1 - 0.82 * 0.38) * Math.pow((1 - t) / 0.18, 0.8));
    const th = thick * (1 - t * 0.55);
    // 4 vértices: gume verdadeiro (-Y), face +X, gume falso (+Y), face -X
    pos.push(0, gy - w, z, th, gy, z, 0, gy + w, z, -th, gy, z);
    uv.push(0, z, 0.5, z, 1, z, 1.5, z);
  }
  for (let i = 0; i < segs; i++) for (let k = 0; k < 4; k++) {
    const a = i * 4 + k, b = i * 4 + ((k + 1) % 4), c = a + 4, d = b + 4;
    idx.push(a, c, b, b, c, d);
  }
  const blade: Geo = { pos, nrm: [], uv, idx };
  // normais facetadas suaves suficientes
  const tmp = new THREE.BufferGeometry();
  tmp.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  tmp.setIndex(idx);
  tmp.computeVertexNormals();
  blade.nrm = Array.from(tmp.getAttribute('normal').array as Float32Array);
  tmp.dispose();
  steel.push(blade);
  // guarda
  const gw = def.guardWidth;
  steel.push(box(0.018, gw, 0.016, [0, gy, 0.055]));
  steel.push(ellipsoid(0.014, 0.014, 0.014, [0, gy - gw / 2, 0.055]), ellipsoid(0.014, 0.014, 0.014, [0, gy + gw / 2, 0.055]));
  if (kind === 'montante') {
    // anéis laterais e ricasso
    steel.push(lathe([[0.03, -0.004], [0.034, 0.0], [0.03, 0.004]], { axis: 'x', segs: 12, offset: [0, gy, 0.1] }));
    steel.push(box(0.012, bw * 0.8, 0.16, [0, gy, 0.15]));
  }
  // cabo
  const gl = def.gripLength;
  grip.push(cylinder(0.016, 0.017, gl - 0.02, 10, [0, gy, 0.045 - (gl - 0.02) / 2], [90, 0, 0]));
  // pomo
  if (kind === 'dagger') steel.push(ellipsoid(0.02, 0.02, 0.018, [0, gy, 0.045 - gl + 0.01]));
  else steel.push(lathe([[0.0, -0.016], [0.03, -0.012], [0.034, 0.0], [0.03, 0.012], [0.0, 0.016]], { axis: 'z', segs: 14, offset: [0, gy, 0.045 - gl + 0.0] }));
  return { steel, grip };
}
