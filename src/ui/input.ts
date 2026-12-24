// Teclado + mouse (pointer lock) -> InputFrame do jogador. A câmera escreve yaw/pitch aqui.
import { BTN, STANCE, neutralInput, withStance, type InputFrame } from '../sim/input.ts';
import { FreeControl, type FreeAim, type FreeKnight } from './freecam.ts';
import { OP_CLOSE, OP_OPEN, packInv } from '../sim/br/inv.ts';

const KEYMAP: Record<string, number> = {
  Space: BTN.ROLL, ShiftLeft: BTN.SPRINT, ShiftRight: BTN.SPRINT, KeyR: BTN.THRUST, KeyQ: BTN.KICK,
  KeyE: BTN.INTERACT, KeyB: BTN.BANDAGE, KeyH: BTN.DRINK, KeyG: BTN.DROP, KeyC: BTN.GRAB, KeyT: BTN.SPECIAL,
};

/**
 * Pegada (F): só troca segurando a tecla esse tempo (s). Um toque sem querer (no PUBG o F é pegar) virava a espada
 * de ponta-cabeça na mão (mordschlag). Bots, treino e testes continuam mandando o botão direto.
 */
export const GRIP_HOLD = 0.5;

/** Trava o mouse no canvas (o Chrome novo devolve uma Promise que rejeita sem gesto do usuário). */
export function lockPointer(el: HTMLElement) {
  try { (el.requestPointerLock?.() as unknown as Promise<void> | undefined)?.catch?.(() => {}); } catch { /* sem pointer lock */ }
}

/** Travado no alvo: o mouse vertical sobe e desce a mira (altura do golpe) por cima do enquadramento automático. */
export const LOCK_AIM = { min: -0.8, max: 1.0 };
export function lockAimStep(aim: number, dy: number, sensitivity: number, invertY: boolean): number {
  return Math.max(LOCK_AIM.min, Math.min(LOCK_AIM.max, aim - dy * sensitivity * (invertY ? -1 : 1)));
}
/**
 * Altura do golpe travado: a reta do meu peito ao do alvo (`rise` m mais alto, a `dist` m; no plano 0, golpe no meio)
 * mais o ajuste do mouse. Não sai do ângulo da câmera: ela olha de mais alto e mandava todo corte para as pernas.
 */
export function lockedPitch(rise: number, dist: number, aim: number): number {
  return Math.max(-1.2, Math.min(1.1, Math.atan2(rise, Math.max(dist, 1)) + aim));
}

export class PlayerInput {
  readonly frame: InputFrame = neutralInput();
  yaw = 0;
  pitch = 0;
  sensitivity = 0.0022;
  invertY = false;
  private keys = new Set<string>();
  /** F: quando começou a ser segurado (ms) e se a troca de pegada já saiu nesta pressão */
  private gripDownAt = -1;
  private gripFired = false;
  private mouse = 0;
  private wheelSlot = -1;
  /** Pedido de travar/destravar alvo (borda). */
  lockToggle = false;
  zoom = 0;
  locked = false;
  enabled = true;
  /** Câmera livre (opção): sem alvo travado, o cavaleiro vira para onde anda. */
  freeCam = true;
  readonly free = new FreeControl();
  /** O main passa o cavaleiro do jogador antes de cada sample. */
  me: FreeKnight | null = null;
  /** Mira do centro da tela (o main calcula a cada quadro); null = sem alvo na mira. */
  aim: FreeAim | null = null;
  /** Guarda direcional ligada nas opções. */
  guardDir = false;
  /** O main avisa quando há alvo travado (aí o mouse escolhe o lado da guarda). */
  targetLocked = false;
  /** Travado: quanto o mouse vertical subiu (+) ou desceu a mira. Zera ao travar. */
  lockAim = 0;
  /** Lado escolhido (STANCE.*); começa em cima. */
  stance: number = STANCE.top;
  private flickX = 0;
  /** Alt segurado: olhar em volta sem virar o corpo (estilo PUBG). lookYaw/lookPitch: para onde o corpo seguia. */
  freeLook = false;
  /** V troca o ombro da câmera (1 direito, -1 esquerdo) */
  shoulderSide = 1;
  lookYaw = 0;
  lookPitch = 0;
  /** ao soltar o Alt, a câmera volta para lookYaw durante este tempo (s; o main consome) */
  lookReturn = 0;
  /** Travado sem guarda direcional: puxão lateral do mouse pede troca de alvo (-1 esquerda, +1 direita; o main consome). */
  lockSwitch = 0;
  private swX = 0;
  private swT = 0;
  private flickY = 0;
  private readonly el: HTMLElement;
  /** Battle royale: inventário disponível (I abre) e o painel aberto agora (a sim diz; o main atualiza). */
  invEnabled = false;
  invOpen = false;
  /** Ações de inventário esperando a vez (uma por passo da sim). */
  private invQ: [number, number][] = [];
  private invSeq = 0;

  constructor(el: HTMLElement) {
    this.el = el;
    window.addEventListener('keydown', (e) => {
      if (!this.enabled) return;
      // inventário: I abre/fecha; com o painel aberto, Esc e Tab só fecham (não pausam nem travam alvo)
      if (this.invEnabled && e.code === 'KeyI') { e.preventDefault(); if (!e.repeat) this.queueInv(this.invOpen ? OP_CLOSE : OP_OPEN); return; }
      if (this.invOpen && (e.code === 'Escape' || e.code === 'Tab')) {
        e.preventDefault(); e.stopImmediatePropagation();
        if (!e.repeat) this.queueInv(OP_CLOSE);
        return;
      }
      if (e.code === 'Tab') { e.preventDefault(); if (!e.repeat) this.lockToggle = true; }
      if (e.code === 'Digit1') this.wheelSlot = 0;
      if (e.code === 'Digit2') this.wheelSlot = 1;
      if (e.code === 'Digit3') this.wheelSlot = 2;
      if (e.code === 'Space') e.preventDefault();
      if (e.code === 'KeyV' && !e.repeat && this.freeCam) this.shoulderSide = -this.shoulderSide;
      if ((e.code === 'AltLeft' || e.code === 'AltRight') && this.freeCam) {
        e.preventDefault();
        if (!this.freeLook) { this.freeLook = true; this.lookYaw = this.yaw; this.lookPitch = this.pitch; }
      }
      if (e.code === 'KeyF' && !e.repeat && !this.keys.has('KeyF')) { this.gripDownAt = performance.now(); this.gripFired = false; }
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
      if (e.code === 'KeyF') this.gripDownAt = -1;
      if ((e.code === 'AltLeft' || e.code === 'AltRight') && this.freeLook) { e.preventDefault(); this.endLook(); }
    });
    window.addEventListener('blur', () => { this.keys.clear(); this.gripDownAt = -1; this.mouse = 0; if (this.freeLook) this.endLook(); });
    el.addEventListener('mousedown', (e) => {
      if (!this.enabled) return;
      if (!this.locked && this.invEnabled) { lockPointer(el); return; } // o clique que prende o mouse não vira golpe
      if (!this.locked) lockPointer(el);
      if (e.button === 1) { e.preventDefault(); this.lockToggle = true; }
      this.mouse |= 1 << e.button;
    });
    window.addEventListener('mouseup', (e) => { this.mouse &= ~(1 << e.button); });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => { this.locked = document.pointerLockElement === el; });
    window.addEventListener('mousemove', (e) => {
      if (!this.enabled || !this.locked) return;
      if (this.picking()) { this.flick(e.movementX, e.movementY); return; }
      if (this.targetLocked) { this.switchFlick(e.movementX); this.lockAim = lockAimStep(this.lockAim, e.movementY, this.sensitivity, this.invertY); return; }
      this.yaw -= e.movementX * this.sensitivity;
      this.pitch = Math.max(-1.2, Math.min(1.1, this.pitch - e.movementY * this.sensitivity * (this.invertY ? -1 : 1)));
    });
    el.addEventListener('wheel', (e) => { this.zoom += Math.sign(e.deltaY); }, { passive: true });
  }

  /** No modo direcional e travado no alvo, o mouse escolhe a guarda (a câmera já segue o alvo). Sem alvo, a guarda é automática. */
  picking(): boolean { return this.guardDir && this.targetLocked; }

  /** Um puxão do mouse acima do limiar troca o lado; o resto do movimento é descartado. */
  private flick(dx: number, dy: number) {
    this.flickX = this.flickX * 0.9 + dx;
    this.flickY = this.flickY * 0.9 + dy;
    const T = 28;
    const ax = Math.abs(this.flickX), ay = Math.abs(this.flickY);
    if (Math.max(ax, ay) < T) return;
    if (ay > ax) { if (this.flickY < 0) this.stance = STANCE.top; }
    else this.stance = this.flickX < 0 ? STANCE.left : STANCE.right;
    this.flickX = this.flickY = 0;
  }

  /** Puxão rápido (≈180 px em pouco tempo) troca de alvo; movimento lento é ignorado. Pausa curta entre trocas. */
  private switchFlick(dx: number) {
    const now = performance.now();
    if (now - this.swT < 280) return;
    this.swX = this.swX * 0.85 + dx;
    if (Math.abs(this.swX) < 180) return;
    this.lockSwitch = this.swX > 0 ? 1 : -1;
    this.swX = 0;
    this.swT = now;
  }

  private endLook() { this.freeLook = false; this.lookReturn = 0.3; }

  /** Monta o InputFrame do passo atual. */
  sample(lockTarget: number): InputFrame {
    const f = this.frame;
    const k = (c: string) => (this.keys.has(c) ? 1 : 0);
    f.moveX = k('KeyD') - k('KeyA');
    f.moveZ = k('KeyW') - k('KeyS');
    const l = Math.hypot(f.moveX, f.moveZ);
    if (l > 1) { f.moveX /= l; f.moveZ /= l; }
    let b = 0;
    for (const code of this.keys) b |= KEYMAP[code] ?? 0;
    // pegada: um passo só de botão quando o F completa o tempo segurado (a sim vê a borda e troca uma vez)
    if (this.keys.has('KeyF') && this.gripDownAt >= 0 && !this.gripFired && performance.now() - this.gripDownAt >= GRIP_HOLD * 1000) {
      b |= BTN.GRIP; this.gripFired = true;
    }
    if (this.mouse & 1) b |= BTN.ATTACK;
    if (this.mouse & 4) b |= BTN.GUARD;
    if (!this.enabled) b = 0;
    else if (this.picking()) b = withStance(b, this.stance);
    f.buttons = b;
    f.yaw = this.yaw;
    f.pitch = this.pitch;
    f.lockTarget = lockTarget;
    if (this.freeLook && this.freeCam && lockTarget < 0) { f.yaw = this.lookYaw; f.pitch = this.lookPitch; }
    if (this.freeCam && lockTarget < 0 && this.enabled) this.free.apply(f, this.me, this.freeLook ? null : this.aim);
    else this.free.reset();
    f.slot = this.wheelSlot;
    this.wheelSlot = -1;
    // uma ação de inventário por passo (a sim conta quando o valor muda; a sequência separa duas iguais)
    const a = this.invQ.shift();
    if (a) { f.inv = a[0]; f.invItem = a[1]; } else { f.inv = 0; f.invItem = 0; }
    return f;
  }

  /** Pede uma ação de inventário (vai na entrada do próximo passo). */
  queueInv(op: number, src = 0, dst = 0, uid = 0) {
    if (this.invQ.length < 8) this.invQ.push([packInv(op, src, dst, this.invSeq++), uid]);
  }

  /** Solta só os botões (o painel abriu: o clique segurado não fica preso). */
  releaseButtons() { this.mouse = 0; }

  /** Solta tudo (ao pausar/voltar: o clique que trava o mouse não vira golpe). */
  clear() { this.invQ.length = 0; this.keys.clear(); this.gripDownAt = -1; this.mouse = 0; this.lockToggle = false; this.zoom = 0; this.stance = STANCE.top; this.flickX = this.flickY = 0; this.lockSwitch = 0; this.freeLook = false; this.lookReturn = 0; this.swX = 0; this.free.reset(); }

  isDown(code: string) { return this.keys.has(code); }
  /** 0..1 do F segurado até trocar a pegada (0 = solto ou já trocou), para o anel do painel */
  gripHold(): number {
    if (!this.keys.has('KeyF') || this.gripDownAt < 0 || this.gripFired) return 0;
    return Math.min(1, (performance.now() - this.gripDownAt) / (GRIP_HOLD * 1000));
  }
  get element() { return this.el; }
}
