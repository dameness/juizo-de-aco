// Câmera livre: a câmera gira solta com o mouse. Padrão (estilo PUBG): o corpo segue a câmera e WASD anda de lado e de
// costas; Alt segura o corpo para olhar em volta. Opção "solta": o cavaleiro vira para onde anda (WASD relativo à câmera).
// Na hora de lutar (golpe, chute, agarrão, guarda) ele vira para onde a câmera olha e anda de lado, como no modo
// clássico. Só traduz a entrada do jogador para o InputFrame de sempre: a sim não muda (rede e replay iguais).
import { BTN, type InputFrame } from '../sim/input.ts';
import { wrapAngle } from '../sim/math.ts';
import { WEAPONS, type WeaponTypeId } from '../sim/data.ts';

const DT = 1 / 60;
/** Botões que viram o cavaleiro para a câmera. */
const AIM = BTN.ATTACK | BTN.THRUST | BTN.KICK | BTN.GRAB | BTN.SPECIAL;
/** depois de um golpe, segue encarando a câmera por este tempo (s) */
const AIM_HOLD = 0.7;
/** o golpe espera o cavaleiro virar até este erro (rad) ou este tempo (s) */
const FACE_OK = 0.55, FACE_WAIT = 0.35;
/** recuo com corte: espera o rolamento acabar no máximo este tempo (s) */
const BACK_WAIT = 1.0;

/** O que a câmera livre precisa saber do cavaleiro do jogador. */
export interface FreeKnight { yaw: number; state: string; busy: boolean }

export class FreeControl {
  /** true (padrão, estilo PUBG): o corpo segue a câmera e WASD anda de lado/de costas; false: vira para onde anda. */
  follow = true;
  private prev = 0;
  private aimT = 0;
  private pend = 0;
  private pendT = 0;
  /** recuo com corte (S + esquerdo): 0 parado, 1 rolando para trás, depois solta o corte */
  private back = 0;
  private backT = 0;
  private sawRoll = false;

  reset() { this.prev = 0; this.aimT = 0; this.pend = 0; this.back = 0; }

  /** true enquanto encara a câmera (luta); false andando solto. */
  get fighting() { return this.aimT > 0 || this.back > 0; }

  /**
   * f chega com moveX/moveZ do teclado (relativos à câmera), yaw = yaw da câmera e os botões crus.
   * Sai com o yaw do corpo, o movimento no referencial dele e os botões (golpes podem esperar o giro).
   */
  apply(f: InputFrame, me: FreeKnight | null, aim: FreeAim | null = null) {
    // com mira: o golpe vai para o ponto do centro da tela (corpo vira para ele, altura pela zona)
    if (aim?.zone || aim?.bow) f.pitch = aim.pitch;
    const camYaw = f.yaw;
    const cam = aim ? aim.yaw : camYaw;
    const raw = f.buttons;
    const pressed = raw & ~this.prev;
    this.prev = raw;
    if (!me) return;
    const mx = f.moveX, mz = f.moveZ;

    // S + esquerdo: rola para trás e corta saindo do rolamento
    if (this.back === 0 && !aim?.bow && pressed & BTN.ATTACK && mz < -0.5 && Math.abs(mx) < 0.5 && me.state === 'stand' && !me.busy) {
      this.back = 1; this.backT = 0; this.sawRoll = false;
      f.yaw = cam; f.moveX = 0; f.moveZ = -1;
      f.buttons = (raw & ~AIM) | BTN.ROLL;
      this.aimT = AIM_HOLD;
      return;
    }
    if (this.back > 0) {
      this.backT += DT;
      if (me.state === 'roll') this.sawRoll = true;
      f.yaw = cam;
      f.buttons = raw & ~(AIM | BTN.ROLL);
      // rolou e voltou de pé (ou não rolou: sem fôlego): solta o corte
      if ((this.sawRoll && me.state === 'stand') || (!this.sawRoll && this.backT > 0.1) || this.backT > BACK_WAIT) {
        f.buttons |= BTN.ATTACK;
        this.back = 0;
        this.aimT = AIM_HOLD;
      }
      return;
    }

    if (pressed & AIM) this.aimT = AIM_HOLD;
    if (raw & (BTN.GUARD | AIM) || me.busy) this.aimT = Math.max(this.aimT, 0.15);

    if (this.aimT > 0) {
      // lutando: encara a mira e anda de lado (como o modo clássico); o teclado continua relativo à câmera
      this.aimT -= DT;
      f.yaw = cam;
      if (cam !== camYaw) {
        // mundo = frente*z + direita*x (direita de yaw é (-cos, sin)); reprojeta no referencial da mira
        const wx = Math.sin(camYaw) * f.moveZ - Math.cos(camYaw) * f.moveX, wz = Math.cos(camYaw) * f.moveZ + Math.sin(camYaw) * f.moveX;
        f.moveZ = wx * Math.sin(cam) + wz * Math.cos(cam);
        f.moveX = -wx * Math.cos(cam) + wz * Math.sin(cam);
      }
      // golpe apertado de costas: espera virar (pouco), senão sairia para o lado errado
      const err = Math.abs(wrapAngle(cam - me.yaw));
      if (pressed & AIM && err > FACE_OK) { this.pend |= pressed & AIM; this.pendT = FACE_WAIT; }
      if (this.pend) {
        this.pendT -= DT;
        if (err <= FACE_OK || this.pendT <= 0) { f.buttons = raw | this.pend; this.pend = 0; }
        else f.buttons = raw & ~this.pend;
      }
      return;
    }

    if (this.follow) {
      // estilo PUBG: o corpo encara a câmera; W/A/S/D andam para frente, de lado e de costas; trota indo para frente/lado
      f.yaw = aim?.face ?? camYaw;
      if (Math.hypot(mx, mz) > 0.05 && mz > -0.3) f.buttons |= BTN.JOG;
      return;
    }
    // andando solto: o corpo vira para onde anda
    const cy = Math.cos(camYaw), sy = Math.sin(camYaw);
    const wx = sy * mz - cy * mx, wz = cy * mz + sy * mx;
    const mag = Math.min(1, Math.hypot(wx, wz));
    if (mag > 0.05) { f.yaw = Math.atan2(wx, wz); f.moveZ = mag; f.moveX = 0; f.buttons |= BTN.JOG; }
    else { f.yaw = me.yaw; f.moveX = 0; f.moveZ = 0; }
  }
}

/** Mira da câmera livre: para onde o corpo vira e a inclinação que escolhe a altura do golpe. */
export interface FreeAim { yaw: number; pitch: number; zone: AimZone | null; /** para onde o corpo olha andando (o ponto da mira, não o eixo da câmera deslocada) */ face?: number; /** arco: pitch é a elevação (rad) da flecha até o ponto da mira */ bow?: boolean }
export type AimZone = 'acima' | 'cabeca' | 'pescoco' | 'peito' | 'quadril' | 'pernas';

/**
 * Altura no corpo do alvo → inclinação do golpe (mesmos limiares do corte e da estocada na sim).
 * u: 0 = pelve, 1 = cabeça.
 */
export function zoneOf(u: number): { zone: AimZone; pitch: number } {
  if (u > 1.3) return { zone: 'acima', pitch: 0.62 }; // corte vertical, estocada no rosto
  if (u > 0.86) return { zone: 'cabeca', pitch: 0.4 }; // corte alto, estocada no rosto
  if (u > 0.68) return { zone: 'pescoco', pitch: 0.22 }; // corte alto, estocada na garganta
  if (u > 0.2) return { zone: 'peito', pitch: 0 }; // corte no meio, estocada no peito
  if (u > -0.3) return { zone: 'quadril', pitch: -0.18 }; // corte no meio, estocada na virilha
  return { zone: 'pernas', pitch: -0.35 }; // corte baixo
}

const ZONE_PART: Record<AimZone, string> = { acima: 'por cima', cabeca: 'cabeça', pescoco: 'pescoço', peito: 'peito', quadril: 'quadril', pernas: 'pernas' };
const ZONE_PITCH: Record<AimZone, number> = { acima: 0.62, cabeca: 0.4, pescoco: 0.22, peito: 0, quadril: -0.18, pernas: -0.35 };

/** O que o clique esquerdo faz com a arma e a pegada: corte, estocada (lança, meia-espada), pancada (maça) ou mordschlag. */
export type StrikeKind = 'cut' | 'thrust' | 'blow' | 'mord';
export function strikeKind(weapon: WeaponTypeId | undefined, grip: string): StrikeKind {
  const head = weapon ? WEAPONS[weapon]?.head : undefined;
  if (head === 'spear') return 'thrust';
  if (head === 'mace') return 'blow';
  if (head || !weapon || weapon === 'dagger') return 'cut';
  return grip === 'half' ? 'thrust' : grip === 'mordschlag' ? 'mord' : 'cut';
}

/** Nome do golpe que o clique solta nesta altura da mira (mesmos limiares da sim: pickCut e a altura da estocada). */
export function swingName(pitch: number, kind: StrikeKind): string {
  if (kind === 'mord') return 'mordschlag';
  if (kind === 'thrust') return pitch > 0.31 ? 'estocada no rosto' : pitch > 0.12 ? 'estocada na garganta' : pitch > -0.15 ? 'estocada no peito' : 'estocada na virilha';
  const h = pitch > 0.55 ? 0 : pitch > 0.18 ? 1 : pitch < -0.22 ? 3 : 2;
  return kind === 'blow' ? ['pancada de cima', 'pancada alta', 'pancada no meio', 'pancada baixa'][h] : ['corte vertical', 'corte alto', 'corte no meio', 'corte baixo'][h];
}

/**
 * Rótulo da mira sem ninguém nela: o golpe desta altura, só se há inimigo de pé por perto (`foesNear`) ou no campo
 * livre (`freePlay`, para testar as alturas no ar). Andando pelo vale era sempre "corte no meio" no meio da tela.
 */
export function idleAimLabel(pitch: number, kind: StrikeKind, foesNear: number, freePlay: boolean): string {
  return foesNear > 0 || freePlay ? swingName(pitch, kind) : '';
}

/** Rótulo da mira no inimigo: a parte do corpo e o golpe que sai nela. */
export function aimLabel(zone: AimZone, kind: StrikeKind = 'cut'): string { return `${ZONE_PART[zone]} · ${swingName(ZONE_PITCH[zone], kind)}`; }

/** O cavaleiro inimigo como uma coluna vertical: posição (x,z), y da pelve e da cabeça, e se ainda está de pé. */
export interface AimBody { x: number; z: number; pelvisY: number; headY: number }

/**
 * Raio do centro da tela contra os corpos: o mais perto que o raio cruza (raio horizontal de 0,42 m) vira o alvo.
 * Devolve o ponto e a altura relativa u, ou null.
 */
export function rayPick(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, bodies: AimBody[], maxT = 9):
  { x: number; y: number; z: number; u: number; i: number } | null {
  const hh = dx * dx + dz * dz;
  if (hh < 1e-6) return null;
  let best: { x: number; y: number; z: number; u: number; i: number } | null = null, bt = maxT;
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    const t = ((b.x - ox) * dx + (b.z - oz) * dz) / hh;
    if (t <= 0 || t >= bt) continue;
    const px = ox + dx * t, pz = oz + dz * t;
    if (Math.hypot(px - b.x, pz - b.z) > 0.42) continue;
    const y = oy + dy * t;
    const span = Math.max(0.3, b.headY - b.pelvisY);
    const u = (y - b.pelvisY) / span;
    if (u < -1.4 || u > 1.35) continue; // passou por cima (logo acima do elmo ainda vale: corte vertical) ou por baixo dos pés
    bt = t;
    best = { x: px, y, z: pz, u, i };
  }
  return best;
}

/**
 * Alvo suave (magnetismo): sem ninguém exatamente na mira, o golpe vai para o inimigo mais alinhado com a câmera num
 * cone à frente, perto o bastante. Pontuação: ângulo pesa mais que distância; o alvo atual só troca se outro for
 * claramente melhor (margem), para não ficar pulando.
 */
export const SOFT = { cone: 0.7, range: 4.6, angleW: 1, distW: 0.45, margin: 0.18 };

export function softPick(px: number, pz: number, camYaw: number, bodies: AimBody[], current: number): number {
  const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
  let best = -1, bs = Infinity, cur = Infinity;
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    const dx = b.x - px, dz = b.z - pz, d = Math.hypot(dx, dz);
    if (d > SOFT.range || d < 1e-3) continue;
    const ang = Math.acos(Math.max(-1, Math.min(1, (dx * fx + dz * fz) / d)));
    if (ang > SOFT.cone) continue;
    const s = (ang / SOFT.cone) * SOFT.angleW + (d / SOFT.range) * SOFT.distW;
    if (i === current) cur = s;
    if (s < bs) { bs = s; best = i; }
  }
  if (current >= 0 && cur < Infinity && cur <= bs + SOFT.margin) return current;
  return best;
}

/** Altura relativa (u: 0 pelve, 1 cabeça) onde o raio passa na distância horizontal do corpo. */
export function heightOnBody(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, b: AimBody): number {
  const hh = Math.max(1e-6, dx * dx + dz * dz);
  const t = Math.max(0, ((b.x - ox) * dx + (b.z - oz) * dz) / hh);
  return (oy + dy * t - b.pelvisY) / Math.max(0.3, b.headY - b.pelvisY);
}

/** Arco seguindo o alvo (Tab): estado do desvio da mira em volta do alvo. */
export interface BowTrack { offYaw: number; offPitch: number; setYaw: number; setPitch: number }
export const BOW_TRACK_LIM = 0.35;
const wrapA = (a: number) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };

/**
 * Um quadro do arco seguindo o alvo. O que o mouse mexeu desde o último quadro (yaw/pitch da entrada contra o que foi
 * posto) vira desvio, até ~20° para cada lado; a câmera corre atrás do peito do alvo mais o desvio. Devolve o novo
 * yaw/pitch da entrada (pitch no sentido da entrada: câmera olha a `pitch*0.8 - 0.1` rad acima da horizontal).
 */
export function bowTrackStep(st: BowTrack, yaw: number, pitch: number, cam: { x: number; y: number; z: number }, chest: { x: number; y: number; z: number }, dt: number): { yaw: number; pitch: number } {
  st.offYaw = Math.max(-BOW_TRACK_LIM, Math.min(BOW_TRACK_LIM, st.offYaw + wrapA(yaw - st.setYaw)));
  st.offPitch = Math.max(-BOW_TRACK_LIM, Math.min(BOW_TRACK_LIM, st.offPitch + (pitch - st.setPitch) * 0.8));
  const dx = chest.x - cam.x, dz = chest.z - cam.z;
  const wantYaw = Math.atan2(dx, dz) + st.offYaw;
  const wantV = Math.atan2(chest.y - cam.y, Math.hypot(dx, dz)) + st.offPitch;
  const k = 1 - Math.exp(-dt * 14);
  yaw += wrapA(wantYaw - yaw) * k;
  pitch += ((0.1 + wantV) * 1.25 - pitch) * k;
  st.setYaw = yaw; st.setPitch = pitch;
  return { yaw, pitch };
}
