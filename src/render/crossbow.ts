// Besta na mão: coronha de madeira ao longo de Z (o punho em (0, GY, 0), como o cabo da espada), arco de aço
// atravessado (X) na ponta, estribo de ferro, gatilho comprido por baixo e a corda, que vai do arco solto até a noz
// quando armada. O virote encaixado corre no sulco de cima (+Y da mão). Só lê o que a view passa (armada, tiro).
import * as THREE from 'three/webgpu';
import { castsShadow, mirrored } from './layers.ts';

const GY = -0.075;
/** da coronha: traseira, frente (onde fica o arco) e a noz que segura a corda armada (z, referencial da mão) */
const BUTT = -0.34, NOSE = 0.46, NUT = 0.04;
/** meia largura do arco de aço */
const PROD = 0.32;
const BOLT_LEN = 0.36;

let MATS: { wood: THREE.MeshStandardNodeMaterial; steel: THREE.MeshStandardNodeMaterial; dark: THREE.MeshStandardNodeMaterial; string: THREE.MeshStandardNodeMaterial; bolt: THREE.MeshStandardNodeMaterial; fletch: THREE.MeshStandardNodeMaterial } | null = null;
function mats() {
  return (MATS ??= {
    wood: new THREE.MeshStandardNodeMaterial({ color: 0x5a3e26, roughness: 0.62, metalness: 0 }),
    steel: new THREE.MeshStandardNodeMaterial({ color: 0x7c8086, roughness: 0.38, metalness: 0.9 }),
    dark: new THREE.MeshStandardNodeMaterial({ color: 0x2c2c30, roughness: 0.5, metalness: 0.8 }),
    string: new THREE.MeshStandardNodeMaterial({ color: 0xd8cfb4, roughness: 0.85, metalness: 0, emissive: 0x1e1a14 }),
    bolt: new THREE.MeshStandardNodeMaterial({ color: 0x7a5a3a, roughness: 0.7, metalness: 0 }),
    fletch: new THREE.MeshStandardNodeMaterial({ color: 0x3a2c22, roughness: 0.9, metalness: 0, side: THREE.DoubleSide }),
  });
}

/** Arco de aço: barra achatada em X, de -PROD a +PROD, as pontas um pouco para trás (-Z). */
function prodGeometry(): THREE.BufferGeometry {
  const segs = 16, rad = 6;
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, x = (t * 2 - 1) * PROD, u = Math.abs(t * 2 - 1);
    const z = -0.05 * u * u;
    const ry = 0.018 * (1 - u * 0.45), rz = 0.008;
    for (let j = 0; j < rad; j++) {
      const a = (j / rad) * Math.PI * 2;
      pos.push(x, Math.sin(a) * ry, z + Math.cos(a) * rz);
    }
  }
  for (let i = 0; i < segs; i++) for (let j = 0; j < rad; j++) {
    const a = i * rad + j, b = i * rad + ((j + 1) % rad), c = a + rad, d = b + rad;
    idx.push(a, c, b, b, c, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _m = new THREE.Vector3(), _d = new THREE.Vector3();
const _yAxis = new THREE.Vector3(0, 1, 0);

export class CrossbowObject {
  readonly group = new THREE.Group();
  private readonly strA: THREE.Mesh;
  private readonly strB: THREE.Mesh;
  private readonly bolt = new THREE.Group();
  private readonly geos: THREE.BufferGeometry[] = [];

  constructor(fine: boolean) {
    const M = mats();
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, parent: THREE.Object3D = this.group) => {
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z); m.rotation.set(rx, ry, rz);
      castsShadow(m); mirrored(m);
      parent.add(m);
      return m;
    };
    const len = NOSE - BUTT;
    // coronha: viga com o sulco em cima, mais alta atrás (encosta no rosto/ombro)
    add(new THREE.BoxGeometry(0.045, 0.05, len), M.wood, 0, GY + 0.035, BUTT + len / 2);
    add(new THREE.BoxGeometry(0.05, 0.075, 0.2), M.wood, 0, GY + 0.02, BUTT + 0.1);
    // ferragem da frente, onde o arco atravessa
    add(new THREE.BoxGeometry(0.06, 0.07, 0.06), M.dark, 0, GY + 0.035, NOSE - 0.03);
    // estribo: aro de ferro na ponta (o pé entra nele para armar)
    add(new THREE.TorusGeometry(0.065, 0.007, 5, 14, Math.PI * 1.25), M.dark, 0, GY + 0.035, NOSE + 0.06, Math.PI / 2, 0, Math.PI * 0.875);
    // arco de aço
    add(prodGeometry(), fine ? M.steel : M.dark, 0, GY + 0.05, NOSE - 0.04);
    // noz (segura a corda) e gatilho comprido por baixo
    add(new THREE.CylinderGeometry(0.014, 0.014, 0.05, 8), M.dark, 0, GY + 0.065, NUT, 0, 0, Math.PI / 2);
    add(new THREE.BoxGeometry(0.012, 0.012, 0.2), M.steel, 0, GY - 0.005, NUT - 0.12, -0.25);
    // virote encaixado no sulco
    const shaft = new THREE.CylinderGeometry(0.0065, 0.0065, BOLT_LEN, 6);
    add(shaft, M.bolt, 0, 0, BOLT_LEN / 2, Math.PI / 2, 0, 0, this.bolt);
    add(new THREE.ConeGeometry(0.012, 0.045, 4), M.steel, 0, 0, BOLT_LEN + 0.02, Math.PI / 2, 0, 0, this.bolt);
    for (let i = 0; i < 2; i++) {
      const f = new THREE.PlaneGeometry(0.03, 0.06);
      add(f, M.fletch, 0, 0, 0.04, -Math.PI / 2, 0, i * Math.PI / 2, this.bolt);
    }
    this.bolt.position.set(0, GY + 0.068, NUT - 0.01);
    this.group.add(this.bolt);
    const str = new THREE.CylinderGeometry(0.0035, 0.0035, 1, 5);
    str.translate(0, 0.5, 0);
    this.geos.push(str);
    this.strA = new THREE.Mesh(str, M.string);
    this.strB = new THREE.Mesh(str, M.string);
    this.group.add(this.strA, this.strB);
    this.update(1, true, 0);
  }

  /**
   * span 0..1: a corda vai do arco solto (0) até a noz (1). bolt: virote encaixado visível. twang 0..1: logo depois
   * do tiro a corda bate para a frente e vibra.
   */
  update(span: number, bolt: boolean, twang: number) {
    const y = GY + 0.05, front = NOSE - 0.04;
    // armada, as pontas do arco vêm um pouco para trás
    const tipZ = front - 0.05 - span * 0.05;
    _a.set(PROD - span * 0.015, y, tipZ);
    _b.set(-_a.x, y, tipZ);
    const vib = twang > 0 ? Math.sin(twang * 60) * 0.02 * twang : 0;
    _m.set(0, GY + 0.068, front - 0.07 - span * (front - 0.07 - NUT) + vib);
    this.span(this.strA, _m, _a);
    this.span(this.strB, _m, _b);
    this.bolt.visible = bolt;
  }

  private span(mesh: THREE.Mesh, from: THREE.Vector3, to: THREE.Vector3) {
    _d.copy(to).sub(from);
    const len = _d.length();
    mesh.position.copy(from);
    mesh.quaternion.setFromUnitVectors(_yAxis, _d.multiplyScalar(1 / len));
    mesh.scale.set(1, len, 1);
  }

  dispose() { for (const g of this.geos) g.dispose(); }
}
