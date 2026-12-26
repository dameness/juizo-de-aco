// Sombra de contato (presets sem oclusão de tela): uma mancha escura e macia no chão sob cada cavaleiro e cavalo, por baixo
// da sombra de verdade do sol. Uma malha instanciada, uma chamada de desenho; ninguém parece flutuar.
import * as THREE from 'three/webgpu';
import { uv, float, smoothstep, vec3 } from 'three/tsl';
import type { Sim } from '../sim/sim.ts';
import { B } from '../sim/skeleton.ts';

const MAX = 48;

export class BlobShadows {
  readonly mesh: THREE.InstancedMesh;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  private s = new THREE.Vector3();
  private p = new THREE.Vector3();
  private qy = new THREE.Quaternion();
  private up = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Scene) {
    const mat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
    const d = uv().sub(0.5).length().mul(2);
    mat.colorNode = vec3(0, 0, 0);
    mat.opacityNode = float(1).sub(smoothstep(0.1, 1, d)).mul(0.42);
    mat.polygonOffset = true; mat.polygonOffsetFactor = -2; mat.polygonOffsetUnits = -2;
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, MAX);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.count = 0;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  update(sim: Sim, ground: (x: number, z: number) => number, bone: (id: number, b: number) => THREE.Vector3 | null) {
    let n = 0;
    const put = (x: number, z: number, y: number, sx: number, sz: number, yaw: number) => {
      if (n >= MAX) return;
      const g = ground(x, z);
      const h = Math.max(0, y - g);
      const k = Math.max(0.35, 1 - h / 3); // mais alto, mais fraca e menor
      this.p.set(x, g + 0.03, z);
      this.s.set(sx * k, sz * k, 1);
      this.qy.setFromAxisAngle(this.up, yaw).multiply(this.q);
      this.m.compose(this.p, this.qy, this.s);
      this.mesh.setMatrixAt(n++, this.m);
    };
    for (const k of sim.knights) {
      if (k.mount >= 0) continue;
      const pel = bone(k.id, B.Pelvis);
      const x = pel ? pel.x : k.pos.x, z = pel ? pel.z : k.pos.z, y = pel ? pel.y - 0.9 : k.pos.y;
      put(x, z, y, k.dead || k.state !== 'stand' ? 1.6 : 1.0, 1.0, 0);
    }
    for (const h of sim.horses) put(h.pos.x, h.pos.z, h.pos.y - 0.9, 1.3, 2.6, h.yaw);
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    if (n) this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose() { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); }
}
