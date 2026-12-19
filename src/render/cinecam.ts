// Câmera cinematográfica curta das execuções: gira devagar ao lado da cena, baixa, olhando o ponto do golpe.
// Nunca mais que a duração da execução (<= ~2 s com a câmera lenta).
import * as THREE from 'three/webgpu';
import type { Sim } from '../sim/sim.ts';
import { B } from '../sim/skeleton.ts';

export class CineCam {
  active = false;
  t = 0;
  dur = 0;
  climax = 0;
  private attacker = -1;
  private victim = -1;
  private side = 1;
  private wide = false;
  private yaw0 = 0;
  /** ponto para onde a câmera olha (entre o executor e o alvo) */
  readonly center = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly pos = new THREE.Vector3();
  /** distância de foco (DOF no Ultra) */
  focus = 0;

  start(sim: Sim, attacker: number, victim: number, pos: { x: number; y: number; z: number }, dur: number, climax: number, camPos: THREE.Vector3, wide: boolean) {
    this.active = true; this.t = 0; this.dur = dur; this.climax = climax;
    this.attacker = attacker; this.victim = victim;
    const a = sim.knights[attacker];
    this.target.set(pos.x, pos.y, pos.z);
    // lado de onde a câmera já estava (sem cortar para o lado oposto)
    const ax = a.pos.x, az = a.pos.z;
    const dx = pos.x - ax, dz = pos.z - az;
    const cx = camPos.x - ax, cz = camPos.z - az;
    this.side = dx * cz - dz * cx > 0 ? 1 : -1;
    this.yaw0 = Math.atan2(dx, dz);
    this.wide = wide;
  }

  /** Atualiza e escreve a câmera. Devolve false quando acabou. */
  update(dt: number, sim: Sim, cam: THREE.PerspectiveCamera): boolean {
    if (!this.active) return false;
    this.t += dt;
    if (this.t >= this.dur) { this.active = false; this.focus = 0; return false; }
    const a = sim.knights[this.attacker], v = sim.knights[this.victim];
    const ac = a.body.pos[B.Chest];
    const vt = v.body.pos[v.severed[B.Head] ? B.Chest : B.Head];
    // centro entre o peito do executor e o alvo, puxado para o alvo
    this.center.set((ac.x + vt.x * 2) / 3, (ac.y + vt.y * 2) / 3, (ac.z + vt.z * 2) / 3);
    const u = this.t / this.dur;
    // a linha executor→alvo muda enquanto ele se posiciona: segue suave
    const yl = Math.atan2(vt.x - a.pos.x, vt.z - a.pos.z);
    let dy = yl - this.yaw0; while (dy > Math.PI) dy -= Math.PI * 2; while (dy < -Math.PI) dy += Math.PI * 2;
    this.yaw0 += dy * Math.min(1, dt * 6);
    // montante: de perfil (a lâmina desce no quadro); adaga: de frente para o executor, por cima da vítima
    const yaw = this.wide ? this.yaw0 + this.side * (1.5 + u * 0.3) : this.yaw0 + this.side * (0.55 + u * 0.3);
    const dist = (this.wide ? 3.4 : 2.3) - u * 0.3;
    const h = (this.wide ? 0.5 : 0.75) - u * 0.2;
    this.pos.set(this.center.x + Math.sin(yaw) * dist, this.center.y + h, this.center.z + Math.cos(yaw) * dist);
    // entra suave nos primeiros quadros
    const k = Math.min(1, this.t / 0.12);
    cam.position.lerp(this.pos, k < 1 ? k : 1);
    cam.lookAt(this.center);
    this.focus = cam.position.distanceTo(this.center);
    return true;
  }
}
