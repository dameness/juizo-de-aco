// Câmera em terceira pessoa sobre o ombro direito, com trava de alvo e colisão contra o cenário.
import * as THREE from 'three/webgpu';
import type { TreeDef } from '../sim/world/types.ts';

/** trava colada: de CLOSE_FAR (m, sem efeito) a CLOSE_NEAR (efeito cheio); o olhar não desce mais que CLOSE_PITCH (rad) */
const CLOSE_FAR = 2.4, CLOSE_NEAR = 1.1, CLOSE_PITCH = 0.38;
const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _want = new THREE.Vector3(), _dir = new THREE.Vector3(), _start = new THREE.Vector3();

/** Giro do tremor (rad por shake²): golpe comum (shake ~0,5) ~0,3°, pesado (1,2) ~1,6°. */
export const SHAKE_ROT = 0.02;

/**
 * Online o tempo não para no impacto (a sim anda no passo do servidor): a pausa de impacto pedida (`sec` segundos a
 * `scale` da velocidade) vira um soco curto do FOV, maior quanto mais longa e mais lenta seria a pausa (0..0,5).
 */
export function onlineHitPunch(sec: number, scale: number): number {
  return Math.max(0, Math.min(0.5, sec * 2.6 * (1.3 - scale)));
}

export class ThirdPersonCam {
  yaw = 0;
  pitch = 0.12;
  dist = 2.5;
  shoulder = 0.48;
  /** 0/1 pedidos pelo jogo (câmera livre): luta perto afasta e centraliza; correr centraliza. Suavizados aqui. */
  combat = 0;
  sprint = 0;
  /** 0/1: montado (câmera mais alta e mais longe, para ver o cavalo e o caminho) */
  mounted = 0;
  /** travado: a mira do mouse sobe/desce; a câmera acompanha um pouco (m por unidade de mira) */
  aimLift = 0;
  /** 0/1: tensionando o arco (afasta, sobe e abre o ombro, como mirar sobre o ombro) */
  bow = 0;
  private bowK = 0;
  /** 0/1: revistando (painel de saque aberto): a câmera passa para o lado e sobe para o corpo não tapar o recipiente */
  looting = 0;
  /** onde fica o recipiente (a câmera olha para ele enquanto revista) */
  readonly lootAt = new THREE.Vector3();
  private lootK = 0;
  private liftK = 0;
  private mountK = 0;
  private combatK = 0;
  /** ombro: 1 direito, -1 esquerdo (troca suave) */
  side = 1;
  private sideK = 1;
  private sprintK = 0;
  height = 0.22;
  readonly pivot = new THREE.Vector3(0, 1.5, 0);
  private readonly pos = new THREE.Vector3();
  private primed = false;
  private readonly ray = new THREE.Raycaster();
  colliders: THREE.Object3D[] = [];
  /** árvores do mapa: a câmera não entra na copa (puxa para perto do jogador) */
  trees: readonly TreeDef[] = [];
  /** altura do chão (terreno) para a câmera não entrar nele */
  groundAt: (x: number, z: number) => number = () => 0;
  /** Tremor (0..1) somado por eventos. */
  shake = 0;
  /** Para onde a câmera olha sem o giro do tremor: a mira do centro da tela usa esta (tremer não desvia flecha nem golpe). */
  readonly aimDir = new THREE.Vector3(0, 0, 1);
  private shakeT = 0;
  /** 0..1: quanto da enquadração de trava está aplicada (suaviza a troca) */
  private lockK = 0;
  private readonly look = new THREE.Vector3();
  private lookPrimed = false;
  private readonly cam: THREE.PerspectiveCamera;
  constructor(cam: THREE.PerspectiveCamera) { this.cam = cam; }

  /** true se parede, prop ou chão tapa a linha da câmera até `dist` (a mira não "acerta" através do cenário). */
  blocked(o: THREE.Vector3, d: THREE.Vector3, dist: number): boolean {
    for (let s = 0.5; s < dist; s += 0.5) if (o.y + d.y * s < this.groundAt(o.x + d.x * s, o.z + d.z * s) - 0.05) return true;
    this.ray.set(o, d);
    this.ray.near = 0.3; this.ray.far = Math.max(0.31, dist - 0.3);
    const hit = this.ray.intersectObjects(this.colliders, true).length > 0;
    this.ray.near = 0;
    return hit;
  }

  /**
   * Câmeras de cinema (replay, execução): puxa `cam` para perto de `look` se parede, prop ou chão ficar no meio,
   * e mantém acima do terreno. Devolve true se mexeu (quem chama olha de novo para o alvo).
   */
  keepClear(look: THREE.Vector3, cam: THREE.Vector3): boolean {
    let moved = false;
    if (this.colliders.length) {
      _dir.subVectors(cam, look);
      const len = _dir.length();
      if (len > 0.35) {
        _dir.multiplyScalar(1 / len);
        this.ray.set(look, _dir);
        this.ray.near = 0.25; this.ray.far = len + 0.2;
        const hit = this.ray.intersectObjects(this.colliders, true)[0];
        this.ray.near = 0;
        if (hit) { cam.copy(look).addScaledVector(_dir, Math.max(0.35, hit.distance - 0.25)); moved = true; }
      }
    }
    const gy = this.groundAt(cam.x, cam.z) + 0.3;
    if (cam.y < gy) { cam.y = gy; moved = true; }
    return moved;
  }

  /**
   * @param focus ponto do jogador (peito, interpolado)
   * @param lockPos alvo travado (peito) ou null
   */
  update(focus: THREE.Vector3, lockPos: THREE.Vector3 | null, dt: number, downed: boolean) {
    // pivô suave (amortece o balanço do ragdoll)
    const k = 1 - Math.exp(-dt * (downed ? 4 : 14));
    if (!this.primed) { this.pivot.copy(focus); this.primed = true; } else this.pivot.lerp(focus, k);
    if (lockPos) {
      const dx = lockPos.x - this.pivot.x, dz = lockPos.z - this.pivot.z;
      const wantYaw = Math.atan2(dx, dz);
      let d = wantYaw - this.yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.yaw += d * (1 - Math.exp(-dt * 8));
      const dist = Math.hypot(dx, dz);
      const wantPitch = Math.atan2(this.pivot.y - lockPos.y + 0.25, Math.max(dist, 1)) * 0.8 + 0.08;
      this.pitch += (wantPitch - this.pitch) * (1 - Math.exp(-dt * 5));
    }
    _f.set(Math.sin(this.yaw) * Math.cos(this.pitch), -Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch));
    // direita da câmera olhando para +Z é -X
    _r.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw));
    // travado: câmera mais perto e mais para o lado, para o adversário não ficar atrás do próprio corpo
    this.lockK += ((lockPos && !downed ? 1 : 0) - this.lockK) * (1 - Math.exp(-dt * 5));
    const L = this.lockK;
    if (lockPos) {
      this.liftK += (this.aimLift - this.liftK) * (1 - Math.exp(-dt * 10));
      _dir.set(lockPos.x, lockPos.y + 0.1 + this.liftK * 0.45, lockPos.z);
      if (!this.lookPrimed) { this.look.copy(_dir); this.lookPrimed = true; } else this.look.lerp(_dir, 1 - Math.exp(-dt * 10));
    } else if (L < 0.01) this.lookPrimed = false;
    this.combatK += (this.combat - this.combatK) * (1 - Math.exp(-dt * 2.5));
    this.sprintK += (this.sprint - this.sprintK) * (1 - Math.exp(-dt * 3));
    this.mountK += (this.mounted - this.mountK) * (1 - Math.exp(-dt * 3));
    this.bowK += (this.bow - this.bowK) * (1 - Math.exp(-dt * 4));
    this.lootK += (this.looting - this.lootK) * (1 - Math.exp(-dt * 4));
    const LK = this.lootK * (1 - L) * (1 - this.mountK);
    const C = this.combatK, S = this.sprintK, M = this.mountK, Bw = this.bowK * (1 - M);
    this.sideK += (this.side - this.sideK) * (1 - Math.exp(-dt * 9));
    // luta perto: só afasta (o deslocamento de ombro fica, senão o próprio corpo tapa o adversário); correndo: centraliza metade
    // luta perto: o ombro abre e a câmera sobe um pouco, para olhar o adversário por cima do próprio ombro (o corpo e o
    // braço da arma não ficam na frente dele no meio da tela)
    const baseSh = (this.shoulder * (1 - 0.5 * S) + 0.22 * C * (1 - Bw) + 0.85 * Bw) * this.sideK, baseD = this.dist + 0.4 * C * (1 - Bw) + 0.2 * S + 1.6 * M + 0.7 * Bw;
    // alvo travado colado (< ~2,4 m): os dois corpos ocupavam o mesmo ponto da tela e a câmera olhava de cima para
    // baixo para dentro do jogador. Abre bem o ombro (a câmera vai para o lado, para separar os dois na tela) e sobe um pouco, e o olhar não passa de CLOSE_PITCH para baixo
    let close = 0;
    if (lockPos) {
      const dh = Math.hypot(lockPos.x - this.pivot.x, lockPos.z - this.pivot.z);
      close = Math.max(0, Math.min(1, (CLOSE_FAR - dh) / (CLOSE_FAR - CLOSE_NEAR))) * L;
      close = close * close * (3 - 2 * close);
    }
    const shoulder = downed ? 0 : baseSh + (1.2 * Math.sign(this.sideK || 1) - baseSh) * L + 1.1 * Math.sign(this.sideK || 1) * close + 1.05 * Math.sign(this.sideK || 1) * LK;
    const dist = (downed ? baseD + 0.4 : baseD + (Math.min(baseD, 1.75) - baseD) * L) - 0.6 * close + 0.35 * LK;
    _want.copy(this.pivot).addScaledVector(_r, shoulder);
    _want.y += this.height + 0.25 * C * (1 - L) * (1 - Bw) + 0.3 * L + 0.35 * M + 0.28 * Bw + 0.25 * close + 0.3 * LK;
    const start = _start.copy(_want); // sem alocar por quadro
    _want.addScaledVector(_f, -dist);
    // colisão com o cenário
    if (this.colliders.length) {
      _dir.subVectors(_want, start);
      const len = _dir.length();
      _dir.normalize();
      this.ray.set(start, _dir);
      this.ray.far = len + 0.2;
      const hit = this.ray.intersectObjects(this.colliders, true)[0];
      if (hit) _want.copy(start).addScaledVector(_dir, Math.max(0.3, hit.distance - 0.2));
    }
    // copa dos pinheiros: o primeiro ponto da linha ombro→câmera dentro de uma copa segura a câmera antes dele
    if (this.trees.length) this.clearCanopy(start, _want);
    _want.y = Math.max(_want.y, this.groundAt(_want.x, _want.z) + 0.3);
    this.pos.copy(_want);
    this.cam.position.copy(this.pos);
    // tremor: deslocamento e um giro pequeno. Só o deslocamento (até ~2 cm num golpe comum) não chegava a 1 pixel no
    // Mínimo (meia resolução); o giro (~0,3° no golpe comum, ~1,6° no pesado) é o que se vê
    let shakeRot = 0;
    if (this.shake > 0) {
      this.shakeT += dt * 40;
      const s = this.shake * this.shake * 0.05;
      this.cam.position.x += Math.sin(this.shakeT * 1.3) * s;
      this.cam.position.y += Math.sin(this.shakeT * 1.7 + 1) * s;
      shakeRot = this.shake * this.shake * SHAKE_ROT;
      this.shake = Math.max(0, this.shake - dt * 2.5);
    }
    if (L > 0.001 && this.lookPrimed) {
      // olha para o alvo, com o alvo um pouco à direita do centro e o jogador embaixo à esquerda
      _dir.subVectors(this.look, this.pos).normalize();
      const yaw = Math.atan2(_dir.x, _dir.z) + 0.03, pitch = Math.max(Math.asin(Math.max(-1, Math.min(1, _dir.y))) - 0.03, -CLOSE_PITCH - (1 - close) * 1.2);
      _dir.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
      _f.lerp(_dir, L).normalize();
    }
    if (LK > 0.001) {
      // revistando: olha para o recipiente (o corpo, que estava no meio da tela entre a câmera e ele, sai para o lado)
      _dir.subVectors(this.lootAt, this.pos).normalize();
      _f.lerp(_dir, LK * 0.85).normalize();
    }
    this.aimDir.copy(_f);
    this.cam.lookAt(this.cam.position.x + _f.x, this.cam.position.y + _f.y, this.cam.position.z + _f.z);
    if (shakeRot > 0) {
      this.cam.rotateX(Math.sin(this.shakeT * 2.1 + 0.5) * shakeRot);
      this.cam.rotateY(Math.sin(this.shakeT * 1.45 + 2.2) * shakeRot * 0.6);
      this.cam.rotateZ(Math.sin(this.shakeT * 1.15 + 4) * shakeRot * 0.5);
    }
  }

  /** true se (x, y, z) está dentro da copa de algum pinheiro de `near` (cone: base larga embaixo, ponta no alto). */
  private inCanopy(near: readonly TreeDef[], x: number, y: number, z: number): boolean {
    for (const t of near) {
      const hy = (y - t.y) / t.s;
      const H = t.kind === 0 ? 11 : 13.5, y0 = t.kind === 0 ? 1.9 : 0.9, R0 = t.kind === 0 ? 2.75 : 2.35;
      if (hy < y0 || hy > H) continue;
      const r = (R0 + (0.3 - R0) * (hy - y0) / (H - y0)) * t.s * 0.95;
      const dx = x - t.x, dz = z - t.z;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return false;
  }

  private readonly nearTrees: TreeDef[] = [];
  private clearCanopy(start: THREE.Vector3, want: THREE.Vector3) {
    const near = this.nearTrees;
    near.length = 0;
    for (const t of this.trees) {
      if (t.kind > 1) continue; // árvore morta: só galhos
      const dx = t.x - start.x, dz = t.z - start.z, r = 3 * t.s + 5;
      if (dx * dx + dz * dz < r * r) near.push(t);
    }
    if (!near.length) return;
    _dir.subVectors(want, start);
    const len = _dir.length();
    if (len < 0.5) return;
    _dir.multiplyScalar(1 / len);
    for (let d = 0.4; d <= len; d += 0.15) {
      if (this.inCanopy(near, start.x + _dir.x * d, start.y + _dir.y * d, start.z + _dir.z * d)) {
        want.copy(start).addScaledVector(_dir, Math.max(0.5, d - 0.25));
        return;
      }
    }
  }

  zoomBy(steps: number) { this.dist = Math.max(1.6, Math.min(4.5, this.dist * (1 + steps * 0.1))); }
}
