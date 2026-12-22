// Carregamento do Jolt (WASM embutido: funciona igual no browser e no Node) e o mundo físico da sim.
import type JoltNS from 'jolt-physics/wasm-compat';
import { DT, GRAVITY, PHYSICS_SUBSTEPS } from '../constants.ts';
import type { Q4, V3 } from '../math.ts';

export type Jolt = typeof JoltNS;
export type JBody = JoltNS.Body;

let J: Jolt | null = null;
let loading: Promise<Jolt> | null = null;

export async function loadJolt(): Promise<Jolt> {
  if (J) return J;
  // import dinâmico: o WASM embutido (~56% do código do jogo) vira um pacote à parte, baixado e compilado enquanto a página
  // já mostra a tela de carregamento e inicia o renderer (main.ts chama loadJolt() cedo); no Node o efeito é o mesmo de antes
  if (!loading) loading = import('jolt-physics/wasm-compat').then((mod) => mod.default()).then((m) => { J = m as Jolt; return J; });
  return loading;
}
export function jolt(): Jolt {
  if (!J) throw new Error('Jolt não carregado: chame loadJolt() antes');
  return J;
}

// Camadas de objeto
export const L_STATIC = 0; // mundo estático
export const L_BODY = 1; // partes dos ragdolls
export const L_DEBRIS = 2; // membros decepados, armas e peças soltas
export const L_CHAR = 3; // cápsulas CharacterVirtual (só colidem com o estático)
export const L_PROBE = 4; // consultas de sweep contra corpos
export const L_LIMB = 5; // pernas de cavaleiro em pé: animadas, não tocam o estático (o chão é da cápsula)
export const L_HORSE = 6; // corpo do cavalo (tronco, pescoço, cabeça): cinemático, segue a pose do cavalo
const L_CHAR_HORSE = 7; // consulta da cápsula de quem anda a pé: o estático e o corpo dos cavalos
const NUM_LAYERS = 8;

export interface RayHit { fraction: number; bodyId: number; point: V3 }
/** Raio reutilizável (sem alocar por consulta): origem, direção (com o comprimento) e o resultado. */
export interface RayQ { ox: number; oy: number; oz: number; dx: number; dy: number; dz: number; f: number; body: number }
export const newRayQ = (): RayQ => ({ ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 0, f: -1, body: -1 });

/** Mundo físico. Um por partida. Envolve o JoltInterface e oferece utilitários sem alocar no heap WASM a cada chamada. */
export class PhysicsWorld {
  readonly J: Jolt;
  readonly iface: JoltNS.JoltInterface;
  readonly system: JoltNS.PhysicsSystem;
  readonly bi: JoltNS.BodyInterface;
  readonly groupFilter: JoltNS.GroupFilterTable;
  // temporários reutilizáveis
  readonly tv: JoltNS.Vec3; readonly tv2: JoltNS.Vec3; readonly tr: JoltNS.RVec3; readonly tq: JoltNS.Quat;
  private ray: JoltNS.RRayCast; private raySettings: JoltNS.RayCastSettings;
  private rayCollector: JoltNS.CastRayClosestHitCollisionCollector;
  readonly bpFilterStatic: JoltNS.DefaultBroadPhaseLayerFilter;
  readonly objFilterStatic: JoltNS.DefaultObjectLayerFilter;
  readonly bpFilterChar: JoltNS.DefaultBroadPhaseLayerFilter;
  readonly objFilterChar: JoltNS.DefaultObjectLayerFilter;
  /** cápsula de quem anda a pé: estático e corpo dos cavalos */
  readonly bpFilterWalker: JoltNS.DefaultBroadPhaseLayerFilter;
  readonly objFilterWalker: JoltNS.DefaultObjectLayerFilter;
  readonly bodyFilter: JoltNS.BodyFilter;
  readonly shapeFilter: JoltNS.ShapeFilter;
  /** Mapa id do corpo -> dono (para identificar acertos de raycast). */
  readonly owners = new Map<number, { kind: string; id: number; part: number }>();
  /** Caixas estáticas do mapa: id do corpo -> índice em world.statics (escalar só vale nelas: terreno e troncos não). */
  readonly staticBoxes = new Map<number, number>();
  // consulta de cápsula contra o estático (cabe aqui?)
  private fitSettings: JoltNS.CollideShapeSettings;
  private fitCollector: JoltNS.CollideShapeAnyHitCollisionCollector;
  private fitMat: JoltNS.RMat44;
  private fitScale: JoltNS.Vec3;
  private fitBase: JoltNS.RVec3;

  constructor() {
    const Jm = jolt();
    this.J = Jm;
    const settings = new Jm.JoltSettings();
    settings.mMaxBodies = 4096;
    settings.mMaxBodyPairs = 16384;
    settings.mMaxContactConstraints = 8192;
    settings.mMaxWorkerThreads = 0;
    const objFilter = new Jm.ObjectLayerPairFilterTable(NUM_LAYERS);
    objFilter.EnableCollision(L_STATIC, L_BODY);
    objFilter.EnableCollision(L_STATIC, L_DEBRIS);
    objFilter.EnableCollision(L_BODY, L_BODY);
    objFilter.EnableCollision(L_BODY, L_DEBRIS);
    objFilter.EnableCollision(L_DEBRIS, L_DEBRIS);
    objFilter.EnableCollision(L_CHAR, L_STATIC);
    objFilter.EnableCollision(L_PROBE, L_BODY);
    objFilter.EnableCollision(L_LIMB, L_BODY);
    objFilter.EnableCollision(L_LIMB, L_LIMB);
    objFilter.EnableCollision(L_LIMB, L_DEBRIS);
    objFilter.EnableCollision(L_PROBE, L_LIMB);
    // cavalo sólido: ragdolls, pernas, armas e destroços batem no corpo dele; a cápsula do cavaleiro também (pela
    // consulta L_CHAR_HORSE). A cápsula do próprio cavalo e os raios "contra o estático" continuam em L_CHAR (o cavalo
    // não se acha parede de si mesmo, câmera e escalada não sobem nele)
    objFilter.EnableCollision(L_HORSE, L_BODY);
    objFilter.EnableCollision(L_HORSE, L_LIMB);
    objFilter.EnableCollision(L_HORSE, L_DEBRIS);
    objFilter.EnableCollision(L_CHAR_HORSE, L_STATIC);
    objFilter.EnableCollision(L_CHAR_HORSE, L_HORSE);
    const BP_STATIC = new Jm.BroadPhaseLayer(0);
    const BP_MOVING = new Jm.BroadPhaseLayer(1);
    const bpIface = new Jm.BroadPhaseLayerInterfaceTable(NUM_LAYERS, 2);
    bpIface.MapObjectToBroadPhaseLayer(L_STATIC, BP_STATIC);
    bpIface.MapObjectToBroadPhaseLayer(L_BODY, BP_MOVING);
    bpIface.MapObjectToBroadPhaseLayer(L_DEBRIS, BP_MOVING);
    bpIface.MapObjectToBroadPhaseLayer(L_CHAR, BP_MOVING);
    bpIface.MapObjectToBroadPhaseLayer(L_PROBE, BP_MOVING);
    bpIface.MapObjectToBroadPhaseLayer(L_LIMB, BP_MOVING);
    bpIface.MapObjectToBroadPhaseLayer(L_HORSE, BP_MOVING);
    bpIface.MapObjectToBroadPhaseLayer(L_CHAR_HORSE, BP_MOVING);
    settings.mObjectLayerPairFilter = objFilter;
    settings.mBroadPhaseLayerInterface = bpIface;
    settings.mObjectVsBroadPhaseLayerFilter = new Jm.ObjectVsBroadPhaseLayerFilterTable(bpIface, 2, objFilter, NUM_LAYERS);
    this.iface = new Jm.JoltInterface(settings);
    Jm.destroy(settings);
    this.system = this.iface.GetPhysicsSystem();
    this.bi = this.system.GetBodyInterface();
    this.system.SetGravity(new Jm.Vec3(0, GRAVITY, 0));
    const ps = this.system.GetPhysicsSettings();
    ps.mNumVelocitySteps = 12;
    ps.mNumPositionSteps = 3;
    ps.mPointVelocitySleepThreshold = 0.08;
    this.system.SetPhysicsSettings(ps);

    // Filtro de grupo: cada cavaleiro tem um GroupID; subgrupos (ossos) do mesmo cavaleiro não colidem entre si.
    this.groupFilter = new Jm.GroupFilterTable(32);
    for (let a = 0; a < 32; a++) for (let b = a; b < 32; b++) this.groupFilter.DisableCollision(a, b);
    this.groupFilter.AddRef();

    this.tv = new Jm.Vec3(); this.tv2 = new Jm.Vec3(); this.tr = new Jm.RVec3(); this.tq = new Jm.Quat();
    this.ray = new Jm.RRayCast();
    this.raySettings = new Jm.RayCastSettings();
    this.rayCollector = new Jm.CastRayClosestHitCollisionCollector();
    const ovb = this.iface.GetObjectVsBroadPhaseLayerFilter();
    const olp = this.iface.GetObjectLayerPairFilter();
    this.bpFilterStatic = new Jm.DefaultBroadPhaseLayerFilter(ovb, L_CHAR);
    this.objFilterStatic = new Jm.DefaultObjectLayerFilter(olp, L_CHAR);
    this.bpFilterChar = new Jm.DefaultBroadPhaseLayerFilter(ovb, L_CHAR);
    this.objFilterChar = new Jm.DefaultObjectLayerFilter(olp, L_CHAR);
    this.bpFilterWalker = new Jm.DefaultBroadPhaseLayerFilter(ovb, L_CHAR_HORSE);
    this.objFilterWalker = new Jm.DefaultObjectLayerFilter(olp, L_CHAR_HORSE);
    this.bodyFilter = new Jm.BodyFilter();
    this.shapeFilter = new Jm.ShapeFilter();
    this.fitSettings = new Jm.CollideShapeSettings();
    this.fitCollector = new Jm.CollideShapeAnyHitCollisionCollector();
    this.fitMat = new Jm.RMat44();
    this.fitScale = new Jm.Vec3(1, 1, 1);
    this.fitBase = new Jm.RVec3(0, 0, 0);
  }

  step(dt = DT) {
    this.iface.Step(dt, PHYSICS_SUBSTEPS);
  }

  vec(x: number, y: number, z: number): JoltNS.Vec3 { this.tv.Set(x, y, z); return this.tv; }
  vec2(x: number, y: number, z: number): JoltNS.Vec3 { this.tv2.Set(x, y, z); return this.tv2; }
  rvec(x: number, y: number, z: number): JoltNS.RVec3 { this.tr.Set(x, y, z); return this.tr; }
  quat(q: Q4): JoltNS.Quat { this.tq.Set(q.x, q.y, q.z, q.w); return this.tq; }

  /** Cria um corpo estático com uma forma já criada. */
  addStatic(shape: JoltNS.Shape, pos: V3, rot: Q4 = { x: 0, y: 0, z: 0, w: 1 }, friction = 0.8): JBody {
    const Jm = this.J;
    const cs = new Jm.BodyCreationSettings(shape, this.rvec(pos.x, pos.y, pos.z), this.quat(rot), Jm.EMotionType_Static, L_STATIC);
    cs.mFriction = friction;
    const body = this.bi.CreateBody(cs);
    Jm.destroy(cs);
    this.bi.AddBody(body.GetID(), Jm.EActivation_DontActivate);
    return body;
  }

  addStaticBox(center: V3, half: V3, rot?: Q4, friction = 0.8): JBody {
    const Jm = this.J;
    const ss = new Jm.BoxShapeSettings(this.vec(half.x, half.y, half.z), 0.02);
    const shape = ss.Create().Get();
    const body = this.addStatic(shape, center, rot, friction);
    Jm.destroy(ss); // o corpo segura a forma (as configurações guardavam outra referência: vazava a cada partida)
    return body;
  }

  /** Terreno: HeightFieldShape do Jolt (amostras [z][x], célula quadrada). */
  addHeightfield(t: { originX: number; originZ: number; size: number; res: number; heights: Float32Array }): JBody {
    const Jm = this.J;
    const ss = new Jm.HeightFieldShapeSettings();
    const c = t.size / (t.res - 1);
    ss.mOffset = new Jm.Vec3(t.originX, 0, t.originZ);
    ss.mScale = new Jm.Vec3(c, 1, c);
    ss.mSampleCount = t.res;
    ss.mBlockSize = 2; // blocos menores: quantização da altura < 2 cm
    ss.mHeightSamples.resize(t.res * t.res);
    const dst = new Float32Array(Jm.HEAPF32.buffer, Jm.getPointer(ss.mHeightSamples.data()), t.res * t.res);
    dst.set(t.heights);
    const shape = ss.Create().Get();
    Jm.destroy(ss);
    return this.addStatic(shape, { x: 0, y: 0, z: 0 }, undefined, 0.9);
  }

  private cylCache = new Map<string, JoltNS.Shape>();
  /** Cilindro vertical estático (troncos). Formas iguais são compartilhadas. */
  addStaticCylinder(base: V3, halfHeight: number, radius: number): JBody {
    const key = `${halfHeight.toFixed(1)}|${radius.toFixed(2)}`;
    let shape = this.cylCache.get(key);
    if (!shape) {
      const ss = new this.J.CylinderShapeSettings(halfHeight, radius, 0.05);
      shape = ss.Create().Get();
      shape.AddRef();
      this.J.destroy(ss);
      this.cylCache.set(key, shape);
    }
    return this.addStatic(shape, { x: base.x, y: base.y + halfHeight, z: base.z });
  }

  removeBody(body: JBody) {
    const id = body.GetID();
    this.owners.delete(id.GetIndexAndSequenceNumber());
    this.bi.RemoveBody(id);
    this.bi.DestroyBody(id);
  }

  /** Raycast contra o mundo estático (chão, paredes). Retorna a fração [0,1] ou -1. */
  rayStatic(from: V3, dir: V3, out?: RayHit): number {
    this.ray.mOrigin.Set(from.x, from.y, from.z);
    this.ray.mDirection.Set(dir.x, dir.y, dir.z);
    this.rayCollector.Reset();
    this.system.GetNarrowPhaseQuery().CastRay(this.ray, this.raySettings, this.rayCollector, this.bpFilterStatic, this.objFilterStatic, this.bodyFilter, this.shapeFilter);
    if (!this.rayCollector.HadHit()) return -1;
    const f = this.rayCollector.mHit.mFraction;
    if (out) {
      out.fraction = f;
      out.bodyId = this.rayCollector.mHit.mBodyID.GetIndexAndSequenceNumber();
      out.point = { x: from.x + dir.x * f, y: from.y + dir.y * f, z: from.z + dir.z * f };
    }
    return f;
  }

  /** Raio contra o estático com o resultado no próprio objeto (f = fração ou -1, body = id do corpo). */
  castStatic(r: RayQ): boolean {
    this.ray.mOrigin.Set(r.ox, r.oy, r.oz);
    this.ray.mDirection.Set(r.dx, r.dy, r.dz);
    this.rayCollector.Reset();
    this.system.GetNarrowPhaseQuery().CastRay(this.ray, this.raySettings, this.rayCollector, this.bpFilterStatic, this.objFilterStatic, this.bodyFilter, this.shapeFilter);
    if (!this.rayCollector.HadHit()) { r.f = -1; r.body = -1; return false; }
    r.f = this.rayCollector.mHit.mFraction;
    r.body = this.rayCollector.mHit.mBodyID.GetIndexAndSequenceNumber();
    return true;
  }

  /** A forma (centro de massa em p, sem giro) cabe ali sem tocar o estático? */
  fitsStatic(shape: JoltNS.Shape, p: V3): boolean {
    const com = shape.GetCenterOfMass();
    const m = this.fitMat.sTranslation(this.rvec(p.x + com.GetX(), p.y + com.GetY(), p.z + com.GetZ()));
    this.fitCollector.Reset();
    this.system.GetNarrowPhaseQuery().CollideShape(shape, this.fitScale, m, this.fitSettings, this.fitBase, this.fitCollector, this.bpFilterStatic, this.objFilterStatic, this.bodyFilter, this.shapeFilter);
    return !this.fitCollector.HadHit();
  }

  /** Altura do chão sob (x,z), procurando de cima para baixo. */
  groundHeight(x: number, z: number, fromY = 200, fallback = 0): number {
    const f = this.rayStatic({ x, y: fromY, z }, { x: 0, y: -(fromY + 50), z: 0 });
    return f < 0 ? fallback : fromY - (fromY + 50) * f;
  }

  dispose() {
    const Jm = this.J;
    // o que esta partida criou com `new` (o heap WASM tem tamanho fixo e é o mesmo de uma partida para a outra:
    // sem isto cada partida deixava ~0,7 MB e uma sessão longa acabava em "Aborted(OOM)")
    for (const o of [this.tv, this.tv2, this.tr, this.tq, this.ray, this.raySettings, this.rayCollector, this.bpFilterStatic, this.objFilterStatic,
      this.bpFilterChar, this.objFilterChar, this.bpFilterWalker, this.objFilterWalker, this.bodyFilter, this.shapeFilter, this.fitSettings, this.fitCollector, this.fitMat, this.fitScale, this.fitBase]) Jm.destroy(o);
    for (const sh of this.cylCache.values()) sh.Release();
    this.cylCache.clear();
    this.groupFilter.Release();
    Jm.destroy(this.iface);
  }
}
