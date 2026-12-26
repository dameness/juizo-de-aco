// Baús e armeiros do battle royale: a tampa abre quando alguém revista, o armeiro mostra as espadas que ainda tem.
// Só lê `sim.br.containers` (carroças e barris já são estáticos do WorldView).
import * as THREE from 'three/webgpu';
import type { BattleRoyale } from '../sim/br/br.ts';
import type { Container } from '../sim/br/loot.ts';
import type { WeaponItem } from '../sim/knight/equipment.ts';
import { surfaceMaterial, worldBoxGeometry } from './materials.ts';
import { buildSwordObject } from './knight/view.ts';
import { WEAPONS } from '../sim/data.ts';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GroundItemsView } from './grounditems.ts';
import { castsShadow } from './layers.ts';

const CHEST_KINDS = new Set(['chest', 'keep', 'house', 'camp']);
const VIEW_DIST = 85;

interface Entry {
  c: Container;
  root: THREE.Group;
  lid: THREE.Group | null;
  open: number;
  swords: THREE.Group | null;
  version: number;
}

export class LootView {
  readonly group = new THREE.Group();
  private entries: Entry[] = [];
  private readonly br: BattleRoyale;
  private readonly wood = surfaceMaterial('wood', { scale: 1, tint: 0x5a4636 });
  private readonly darkWood = surfaceMaterial('wood', { scale: 1, tint: 0x3a2a20 });
  private readonly iron = surfaceMaterial('metal', { scale: 1, tint: 0x2a2724 });
  private readonly brass = surfaceMaterial('metal', { scale: 1, tint: 0x8a6a2a });
  /** peças de armadura, aljavas e bandagens largadas no chão */
  private readonly ground: GroundItemsView;

  constructor(scene: THREE.Scene, br: BattleRoyale) {
    this.br = br;
    scene.add(this.group);
    this.ground = new GroundItemsView(this.group, br);
    for (const c of br.containers) {
      if (c.knight >= 0) continue;
      if (CHEST_KINDS.has(c.kind)) this.entries.push(this.chest(c));
      else if (c.kind === 'rack') this.entries.push(this.rack(c));
    }
  }

  /** Grupo no lugar do recipiente, com +Z local apontando para o lado de onde se alcança. */
  private place(c: Container): THREE.Group {
    const g = new THREE.Group();
    g.position.set(c.pos.x, c.pos.y, c.pos.z);
    const lz = (c.reach.x - c.pos.x) * Math.sin(c.yaw) + (c.reach.z - c.pos.z) * Math.cos(c.yaw);
    g.rotation.y = c.yaw + (lz < 0 ? Math.PI : 0);
    g.updateMatrix(); g.matrixAutoUpdate = false; // recipiente não sai do lugar
    this.group.add(g);
    return g;
  }

  /** Peças paradas do mesmo material dentro de um grupo viram uma malha só (o baú tinha 8 a 12 malhas, o armeiro 6:
   *  centenas de objetos e chamadas de desenho num BR com 56 recipientes). A peça só tem deslocamento, sem giro. */
  private parts = new Map<THREE.Group, Map<THREE.Material, THREE.BufferGeometry[]>>();
  private mesh(g: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) {
    geo.translate(x, y, z);
    let byMat = this.parts.get(g);
    if (!byMat) this.parts.set(g, (byMat = new Map()));
    let list = byMat.get(mat);
    if (!list) byMat.set(mat, (list = []));
    list.push(geo);
  }
  private flush() {
    for (const [g, byMat] of this.parts) for (const [mat, geos] of byMat) {
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (geos.length > 1) for (const x of geos) x.dispose();
      const m = new THREE.Mesh(merged, mat);
      castsShadow(m); m.receiveShadow = true;
      m.matrixAutoUpdate = false; // peça fixa no grupo (a tampa gira o grupo dela, não a malha)
      g.add(m);
    }
    this.parts.clear();
  }

  /** Baú com cintas de ferro; o da torre é mais escuro com ferragens de latão. Colisão: 0,84 × 0,52 × 0,56. */
  private chest(c: Container): Entry {
    const g = this.place(c);
    const keep = c.kind === 'keep';
    const body = keep ? this.darkWood : this.wood, band = keep ? this.brass : this.iron;
    const H = 0.4;
    this.mesh(g, worldBoxGeometry(0.42, H / 2, 0.28), body, 0, H / 2, 0);
    for (const x of keep ? [-0.34, -0.12, 0.12, 0.34] : [-0.3, 0.3]) this.mesh(g, worldBoxGeometry(0.025, H / 2 + 0.006, 0.286), band, x, H / 2, 0);
    // tampa: dobradiça na traseira (z = -0,28)
    const lid = new THREE.Group();
    lid.position.set(0, H, -0.28);
    g.add(lid);
    this.mesh(lid, worldBoxGeometry(0.43, 0.06, 0.29), body, 0, 0.06, 0.28);
    const arc = new THREE.CylinderGeometry(0.29, 0.29, 0.86, 12, 1, false, 0, Math.PI);
    arc.rotateZ(Math.PI / 2); arc.scale(1, 0.34, 1);
    this.mesh(lid, arc, body, 0, 0.12, 0.28);
    for (const x of keep ? [-0.34, -0.12, 0.12, 0.34] : [-0.3, 0.3]) {
      const b = new THREE.CylinderGeometry(0.296, 0.296, 0.05, 12, 1, true, 0, Math.PI);
      b.rotateZ(Math.PI / 2); b.scale(1, 0.36, 1);
      this.mesh(lid, b, band, x, 0.12, 0.28);
    }
    // fechadura
    this.mesh(g, worldBoxGeometry(0.05, 0.06, 0.012), band, 0, H - 0.07, 0.29);
    this.flush();
    return { c, root: g, lid, open: c.opened ? 1 : 0, swords: null, version: -1 };
  }

  /** Armeiro: dois postes, travessas e as espadas de ponta para baixo. Colisão: 1,4 × 1,6 × 0,36. */
  private rack(c: Container): Entry {
    const g = this.place(c);
    for (const x of [-0.66, 0.66]) this.mesh(g, worldBoxGeometry(0.05, 0.8, 0.05), this.darkWood, x, 0.8, 0);
    this.mesh(g, worldBoxGeometry(0.7, 0.035, 0.06), this.darkWood, 0, 1.32, 0);
    this.mesh(g, worldBoxGeometry(0.7, 0.025, 0.12), this.darkWood, 0, 0.12, 0);
    for (const x of [-0.66, 0.66]) this.mesh(g, worldBoxGeometry(0.06, 0.03, 0.18), this.darkWood, x, 0.03, 0);
    this.flush();
    return { c, root: g, lid: null, open: 0, swords: null, version: -1 };
  }

  /** Espadas do armeiro (refeitas quando o conteúdo muda). */
  private fillRack(e: Entry) {
    if (e.swords) { e.swords.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); }); e.swords.removeFromParent(); }
    const s = new THREE.Group();
    const ws = e.c.items.filter((i): i is WeaponItem => i.kind === 'weapon').slice(0, 5);
    ws.forEach((w, i) => {
      const o = buildSwordObject(w);
      // cabo para cima, ponta no chão: +Z da mão vira -Y; encostada na travessa
      o.rotation.set(Math.PI / 2, 0, 0.1 * (i % 2 ? 1 : -1));
      const x = ws.length === 1 ? 0 : -0.48 + (0.96 * i) / (ws.length - 1);
      // lança (1,55 m de lâmina+haste à frente da mão) subiria pelo chão: apoia a ponta no piso
      o.position.set(x, Math.max(1.42, 0.07 + (WEAPONS[w.type]?.bladeLength ?? 0) + 0.02), 0.075 + 0.075);
      s.add(o);
    });
    e.root.add(s);
    e.swords = s;
  }

  update(dt: number, cam: THREE.Vector3) {
    this.ground.update(cam);
    for (const e of this.entries) {
      const d = Math.hypot(e.c.pos.x - cam.x, e.c.pos.z - cam.z);
      e.root.visible = d < VIEW_DIST;
      if (!e.root.visible) continue;
      if (e.lid) {
        const target = e.c.opened ? 1 : 0;
        e.open += (target - e.open) * Math.min(1, dt * 5);
        e.lid.rotation.x = -1.95 * e.open;
      }
      if (e.c.kind === 'rack' && e.version !== e.c.version) { e.version = e.c.version; this.fillRack(e); }
    }
  }

  dispose() {
    this.ground.dispose(); // as malhas do chão ficam no cache (não descartar aqui)
    this.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose(); });
    this.group.removeFromParent();
    this.entries = [];
    void this.br;
  }
}
