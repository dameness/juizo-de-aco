// Ponto de entrada do jogo no browser: menu, duelo, campo de treino, prints, vídeos e bench.
// Cada partida (Match) tem sua sim e suas vistas; trocar de partida descarta as anteriores.
import './ui/style.css';
import * as THREE from 'three/webgpu';
import { Gfx, type Backend } from './render/gfx.ts';
import { Environment, sunDirection } from './render/environment.ts';
import { dressPeaks } from './render/peaks.ts';
import type { WorldDef } from './sim/world/types.ts';
import { WorldView } from './render/worldview.ts';
import { OrbitCam } from './render/orbit.ts';
import { ThirdPersonCam, onlineHitPunch } from './render/tpcam.ts';
import { HorsesView } from './render/horseview.ts';
import { KnightsView } from './render/knight/view.ts';
import { ArrowsView } from './render/bow.ts';
import { aimCast, bowAimAt, bowMuzzle, lobHeight, shotBallistics, type AimHit, type Ballistics } from './sim/combat/arrows.ts';
import { leadAim, leadAim0, leadDepth } from './sim/combat/lead.ts';
import { PerfTuner } from './render/perf.ts';
import { PRESETS, savedPreset, choosePreset, startPreset, type PresetName } from './render/presets.ts';
import { Rain } from './render/rain.ts';
import { matQuality, wetness } from './render/materials.ts';
import { lightQuality } from './render/light.ts';
import { BlobShadows } from './render/blobshadow.ts';
import { Fx } from './render/fx.ts';
import { Gore } from './render/gore.ts';
import { CineCam } from './render/cinecam.ts';
import { TerrainView, heightTexture } from './render/terrain.ts';
import { Trees, Grass } from './render/vegetation.ts';
import { WaterView } from './render/water.ts';
import { Smoke } from './render/fire.ts';
import { FireWall, BodyFire } from './render/zonefx.ts';
import { LootView } from './render/lootview.ts';
import { BrHud } from './ui/brhud.ts';
import { InvPanel } from './ui/invpanel.ts';
import { OP_CLOSE } from './sim/br/inv.ts';
import { makeArmor, makeShield, makeWeapon, type Item } from './sim/knight/equipment.ts';
import { LessonHud } from './ui/lessonhud.ts';
import { LESSONS, lessonById } from './game/lessons.ts';
import { heightAt } from './sim/world/terrain.ts';
import { StatsOverlay } from './ui/stats.ts';
import { PlayerInput, lockPointer, lockedPitch } from './ui/input.ts';
import { Menu, previewFrame, noRoomServerHere, type Settings } from './ui/menu.ts';
import { loadJolt } from './sim/physics/jolt.ts';
import { Hud, threatLead, staminaRefused, cutMark } from './ui/hud.ts';
import { LoadingScreen, WarmModes, nextPaint, type LoadStep } from './ui/loading.ts';
import { KeyHints, BOW_TAB_RANGE, MOUNT_TAB_RANGE } from './ui/keyhints.ts';
import { SmallWindowNotice } from './ui/smallwin.ts';
import { FixedLoop } from './core/loop.ts';
import { BTN, neutralInput, type InputFrame } from './sim/input.ts';
import { CLIMB } from './sim/knight/climb.ts';
import { B, BONE_COUNT } from './sim/skeleton.ts';
import { ReplayBuffer, BONE_F } from './render/replay.ts';
import type { Knight } from './sim/knight/knight.ts';
import type { Sim } from './sim/sim.ts';
import { SPELL, WEAPONS } from './sim/data.ts';
import { dummyInput, type DummyMode } from './sim/ai/dummy.ts';
import { DIFFICULTIES, type Difficulty } from './sim/ai/duelist.ts';
import { EXEC } from './sim/combat/execution.ts';
import { attackLine, strikeReach } from './sim/combat/combat.ts';
import { AudioEngine } from './audio/engine.ts';
import { Match, LOADOUT_INFO, randomFoe, saddleLoadout, type MatchCfg } from './game/match.ts';
import { grabPilot } from './game/grabpilot.ts';
import { CHAMPIONS, afterBout, championById, championDiff, currentChampion, newTourney, parseTourney, type TourneyState } from './game/tourney.ts';
import { TourneyBanner } from './ui/tourneyui.ts';
import { TeamHud, TEAM_NAMES, markVisible } from './ui/teamhud.ts';
import { NetClient } from './net/client.ts';
import { rayPick, zoneOf, aimLabel, strikeKind, idleAimLabel, softPick, heightOnBody, bowTrackStep, type AimBody, type BowTrack } from './ui/freecam.ts';
import { lockPick, lockSwitch } from './ui/target.ts';
import { wrapAngle } from './sim/math.ts';
import { NET_PORT, type NetMode } from './net/proto.ts';

declare global {
  interface Window { __juizo: { ready: boolean; frames: number; errors: string[]; info?: () => unknown; bench?: unknown; sim?: unknown; match?: Match; loop?: { simMs: number } } }
}
window.__juizo = { ready: false, frames: 0, errors: [] };
// a física (WASM) baixa e compila já, junto da inicialização da placa de vídeo; quem precisar dela espera a mesma promessa
void loadJolt().catch((e) => window.__juizo.errors.push(String(e?.stack ?? e)));
window.addEventListener('error', (e) => window.__juizo.errors.push(String(e.message)));

const params = new URLSearchParams(location.search);
type Scene = 'menu' | 'duel' | 'sandbox' | 'bench' | 'vale' | 'br' | 'lesson' | 'team';

/** Roteiro de demonstração (vídeos de verificação): entrada do jogador por tempo. */
function demoInput(name: string, t: number, k: Knight, f: InputFrame) {
  f.moveX = 0; f.moveZ = 0; f.buttons = 0;
  if (name === 'f1') {
    if (t < 1.0) return;
    if (t < 3.0) { f.moveZ = 1; return; }
    if (t < 4.6) { f.moveZ = 1; f.buttons = BTN.SPRINT; return; }
    if (t < 4.7) { f.buttons = BTN.ROLL; f.moveZ = 1; return; }
    if (t < 6.2) return;
    if (t < 6.3) { f.buttons = BTN.ROLL; f.moveX = 1; return; }
    if (t < 7.8) return;
    if (t < 7.9) { f.buttons = BTN.ROLL; f.moveZ = -1; return; }
    if (t > 9.0 && t < 9.05 && k.state === 'stand') k.fall();
    if (t > 13 && t < 15) f.moveX = -1;
  }
  if (name === 'f2') {
    // golpes contra o boneco: cortes nas 4 alturas, estocada, chute, mordschlag
    const at = (t0: number) => t >= t0 && t < t0 + 0.05;
    const seq: [number, number, number, number][] = [
      // tempo, botão, pitch, moveX
      [1.0, BTN.ATTACK, 0, 0], [2.3, BTN.ATTACK, 0.4, -1], [3.6, BTN.ATTACK, 0.7, 0], [4.9, BTN.ATTACK, -0.4, 1],
      [6.2, BTN.THRUST, 0, 0], [8.2, BTN.KICK, 0, 0], [9.6, BTN.GRIP, 0, 0], [9.9, BTN.GRIP, 0, 0], [10.6, BTN.ATTACK, 0, 0],
      [12.2, BTN.GRIP, 0, 0], [13.0, BTN.ATTACK, 0.4, 0],
    ];
    for (const [t0, b, p, mx] of seq) if (at(t0)) { f.buttons = b; f.pitch = p; f.moveX = mx; }
    if (t > 7.2 && t < 8.1) f.moveZ = 0.8;
    if (t > 11.5 && t < 12) f.moveZ = -0.6;
  }
  if (name === 'f3') {
    // brutalidade: corte que decepa, queda, execução; o boneco 2 perde a perna e rasteja
    const at = (t0: number) => t >= t0 && t < t0 + 0.05;
    if (at(1.0)) { f.buttons = BTN.ATTACK; f.pitch = -0.4; f.moveX = -1; }
    if (at(2.4)) { f.buttons = BTN.ATTACK; f.pitch = 0.0; f.moveX = 1; }
    if (at(3.8)) f.buttons = BTN.KICK;
    if (t > 5.6 && t < 6.2) f.moveZ = 0.5;
    if (at(6.3)) f.buttons = BTN.INTERACT;
  }
}

/** Vistas de uma partida (mapa, terreno, vegetação, água, cavaleiros, faíscas, sangue). */
class Views {
  // montadas em build() (assíncrono: cede ao navegador entre as peças, para a tela de carregamento andar)
  wv!: WorldView;
  kv!: KnightsView;
  arrows!: ArrowsView;
  horses!: HorsesView;
  fx!: Fx;
  gore!: Gore;
  terrain: TerrainView | null = null;
  trees: Trees | null = null;
  grass: Grass | null = null;
  water: WaterView | null = null;
  smoke: Smoke | null = null;
  /** battle royale: muralha de fogo, corpos em chamas, baús e armeiros */
  wall: FireWall | null = null;
  bodyFire: BodyFire | null = null;
  loot: LootView | null = null;
  /** escurinho macio no chão sob cada um, onde não há oclusão de tela (Mínimo e Baixo) */
  blobs: BlobShadows | null = null;
  ground: (x: number, z: number) => number = () => 0;
  /** o mundo como ele é desenhado (a serra da borda refeita): é dele que a luz é assada */
  drawn!: WorldDef;
  private heightTex: THREE.DataTexture | null = null;
  /** `tick(fração)`: avisa quanto da montagem já foi e cede ao navegador (a barra desenha) */
  async build(gfx: Gfx, m: Match, tick: (frac: number) => Promise<void> = async () => {}) {
    const w = m.sim.world, pr = gfx.preset, sunDir = sunDirection(w);
    // a serra em volta é refeita só para os olhos (peaks.ts); onde se joga é a mesma altura da sim
    const t = w.terrain && dressPeaks(w.terrain, sunDir.x, sunDir.z, m.cfg.seed);
    this.drawn = t ? { ...w, terrain: t, trees: w.trees?.map((r) => ({ ...r, y: r.y + heightAt(t, r.x, r.z) - heightAt(w.terrain!, r.x, r.z) })) } : w;
    this.ground = t ? (x, z) => heightAt(t, x, z) : () => 0;
    this.wv = new WorldView(gfx.scene);
    this.wv.build(w, this.ground);
    this.wv.drawDistance = pr.drawDistance;
    await tick(0.15);
    if (t) {
      this.terrain = new TerrainView(gfx.scene, t, w.water?.[0]?.level);
      this.terrain.lodBias = pr.lodBias;
      // alturas da sim (não as da serra desenhada): grama e muralha só interessam no chão jogável, e assim a cortina de
      // fogo passa por trás dos picos e aparece nos vãos, em vez de subir por eles
      this.heightTex = heightTexture(w.terrain!);
      const gc = Math.round(9000 * pr.vegetationDensity), gr = 14 + 22 * Math.min(1, pr.vegetationDensity);
      await tick(0.4);
      if (gc > 0) this.grass = new Grass(gfx.scene, t, this.heightTex, this.terrain.splatTex, gc, gr);
    }
    await tick(0.55);
    if (this.drawn.trees?.length) {
      this.trees = new Trees(gfx.scene, this.drawn.trees);
      this.trees.nearDist = 20 + 50 * pr.lodBias;
      this.trees.drawDist = pr.drawDistance;
    }
    if (w.water?.length) this.water = new WaterView(gfx.scene, w.water);
    if (w.lights.some((l) => l.kind === 'fire')) this.smoke = new Smoke(gfx.scene, w.lights, pr.particleScale);
    await tick(0.7);
    this.kv = new KnightsView(gfx.scene);
    if (pr.ao === 'none') this.blobs = new BlobShadows(gfx.scene);
    this.arrows = new ArrowsView(gfx.scene);
    this.horses = new HorsesView(gfx.scene);
    this.horses.cam = gfx.camera.position;
    this.horses.camera = gfx.camera;
    this.horses.drawDist = pr.drawDistance;
    this.horses.detailDist = 45 * pr.lodBias;
    await tick(0.85);
    this.fx = new Fx(gfx);
    this.gore = new Gore(gfx, w.statics);
    this.gore.groundAt = this.ground;
    this.fx.groundAt = this.ground;
    if (m.sim.br && t && this.heightTex) {
      this.wall = new FireWall(gfx.scene, t, this.heightTex, pr.particleScale, pr.name === 'baixo' || pr.name === 'minimo');
      this.bodyFire = new BodyFire(gfx.scene);
      this.loot = new LootView(gfx.scene, m.sim.br);
    }
  }
  /** O preset mudou no meio da partida (Opções ou o autoajuste que desce quando está lento): aplica já o que dá
   *  sem recarregar (distância de desenho, LOD, densidade da grama, sombra falsa), em vez de só na próxima partida. */
  applyPreset(gfx: Gfx) {
    const pr = gfx.preset;
    this.wv.drawDistance = pr.drawDistance;
    if (this.terrain) this.terrain.lodBias = pr.lodBias;
    if (this.trees) { this.trees.nearDist = 20 + 50 * pr.lodBias; this.trees.drawDist = pr.drawDistance; this.trees.receiveShadow = pr.staticShadows; }
    this.horses.detailDist = 45 * pr.lodBias;
    this.horses.drawDist = pr.drawDistance;
    // o clarão das faíscas sai no Baixo e no Mínimo (apagada, a luz pesaria em todo pixel)
    this.fx.setLight(gfx.scene, pr.flashLight);
    this.grass?.setCount(Math.round(9000 * pr.vegetationDensity));
    if (pr.ao === 'none' && !this.blobs) this.blobs = new BlobShadows(gfx.scene);
    else if (pr.ao !== 'none' && this.blobs) { this.blobs.dispose(); this.blobs = null; }
  }
  /** Por quadro: LOD do terreno, árvores visíveis, grama e fumaça seguindo a câmera. */
  update(cam: THREE.PerspectiveCamera, rain: number, wind: number, m: Match, dt: number, t: number) {
    if (m.sim.br) {
      this.wall?.update(m.sim.br.zone, cam, t);
      this.bodyFire?.update(dt, m.sim, cam, (id, b) => this.kv.bonePos(id, b));
      this.loot?.update(dt, cam.position);
    }
    this.blobs?.update(m.sim, this.ground, (id, b) => this.kv.bonePos(id, b));
    this.terrain?.update(cam.position);
    this.trees?.update(cam);
    this.grass?.update(cam.position);
    this.wv.update(cam.position);
    this.smoke?.update(cam, wind);
    if (this.water) this.water.rain.value = rain;
  }
  dispose() {
    this.wv.dispose(); this.kv.dispose(); this.arrows.dispose(); this.horses.dispose(); this.fx.dispose(); this.gore.dispose();
    this.terrain?.dispose(); this.trees?.dispose(); this.grass?.dispose(); this.water?.dispose(); this.smoke?.dispose(); this.heightTex?.dispose();
    this.wall?.dispose(); this.bodyFire?.dispose(); this.loot?.dispose(); this.blobs?.dispose();
  }
}

/** Painel de teclas montado: andamento e fôlego do cavalo de quem monta. */
function rideHint(sim: Sim, p: Knight | null) {
  const h = p && p.mount >= 0 ? sim.horses[p.mount] : null;
  return h ? { gallop: h.gait === 3, stamina: h.stamina, slow: Math.abs(h.speed) <= 3 } : null;
}

/** Parceiros de treino da prévia do menu (sem o arqueiro: dois arqueiros só trocam flechas de longe). */
const SPARRING = ['duelist', 'mail', 'fullplate', 'brute', 'axeman', 'maceman', 'spearman'];
const MENU_PAIRS: [string, string][] = [['duelist', 'fullplate'], ['brute', 'mail'], ['fullplate', 'mail'], ['duelist', 'brute'], ['mail', 'duelist']];

async function boot() {
  const presetParam = params.get('preset') as PresetName | null;
  const preset: PresetName = startPreset(presetParam);
  // ?pl=N: luzes pontuais do preset (medir o custo delas)
  if (params.has('pl')) PRESETS[preset].maxPointLights = Number(params.get('pl'));
  // ?aa=none|fxaa: antisserrilhado do preset (comparar prints e custo)
  if (params.has('aa')) PRESETS[preset].aa = params.get('aa') as typeof PRESETS[PresetName]['aa'];
  matQuality.lite = preset === 'minimo';
  matQuality.anisotropy = preset === 'minimo' ? 1 : preset === 'baixo' ? 2 : 4;
  lightQuality.eachTorch = preset !== 'minimo' && preset !== 'baixo';
  const gfx = new Gfx({ canvasParent: document.getElementById('app')!, preset });
  await gfx.init((params.get('backend') as Backend | null) ?? 'auto');
  const canvas = gfx.renderer.domElement;
  const env = new Environment(gfx);
  const rain = new Rain(gfx.scene, gfx.preset.particleScale);
  const shot = params.get('shot');
  const demo = params.get('demo');
  const auto = params.has('auto');
  let seed = Number(params.get('seed') ?? (shot || demo ? 1 : (Date.now() % 9973)));
  let scene: Scene = (params.get('scene') as Scene | null) ?? (shot === 'menu' || (!shot && !demo) ? 'menu' : shot === 'duelo' || shot === 'aviso' || shot === 'aparo' || shot === 'agarrao' || shot === 'derrubada' || shot === 'torneio' ? 'duel' : 'sandbox');
  if (shot === 'castelo') scene = 'menu';
  if (shot === 'br') scene = 'br';
  if (shot === 'treino') scene = 'lesson';

  const cine = new CineCam();
  const orbit = new OrbitCam(gfx.camera, canvas);
  const tp = new ThirdPersonCam(gfx.camera);
  const input = new PlayerInput(canvas);
  const menu = new Menu(gfx.preset.name);
  const hud = new Hud();
  const ld = new LoadingScreen();
  (window.__juizo as any).loadLog = ld.log; // tempo de cada etapa da última carga (scripts/prof-entrada.ts)
  const keyhints = new KeyHints();
  new SmallWindowNotice();
  const meInfo = { yaw: 0, state: 'stand', busy: false };
  const brhud = new BrHud();
  // painel de saque/inventário (BR): arrastar vira ação de inventário na entrada do jogador
  const invPanel = new InvPanel();
  invPanel.onAction = (op, src, dst, uid) => input.queueInv(op, src, dst, uid);
  invPanel.onClose = () => input.queueInv(OP_CLOSE);
  let invWas = false;
  const lessonHud = new LessonHud();
  const banner = new TourneyBanner();
  const teamHud = new TeamHud();
  // online: a conexão com o servidor (null = fora) e a etiqueta da sala no canto
  let net: NetClient | null = null;
  const netEl = document.createElement('div');
  netEl.id = 'net';
  netEl.className = 'hidden';
  document.getElementById('ui')!.appendChild(netEl);
  let netNote = '', netNoteT = 0;
  const online = () => !!net && !!match?.cfg.seats;
  // reconexão: a sala e a ficha da partida em que você está. A conexão caiu: o jogo tenta voltar sozinho algumas vezes;
  // o servidor manda as entradas da partida toda e o cliente refaz sem desenhar até alcançar ("Reconectando… N%")
  const VOLTA_KEY = 'juizo.volta';
  const RECONNECT_TRIES = 5;
  const RECONNECT_WAIT = [0.5, 1.5, 3, 5, 8];
  let volta: { url: string; code: string; tok: string; loadout: string } | null = null;
  /** tentativas feitas desde a queda; -1 = desistiu (Esc → Reconectar tenta de novo) */
  let retry = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** último quadro com a etiqueta do online e desde quando os quadros vêm sem engasgo (vigia da conexão muda) */
  let netFrameAt = 0, netSmooth = 0;
  const netCatchEl = document.createElement('div');
  netCatchEl.id = 'net-catch';
  netCatchEl.className = 'hidden';
  document.getElementById('ui')!.appendChild(netCatchEl);
  const headV = new THREE.Vector3();
  /** tela: cabeça de um cavaleiro (marca dos aliados) */
  const headOnScreen = (id: number) => {
    const h = views.kv.bonePos(id, B.Head);
    if (!h) return null;
    headV.copy(h); headV.y += 0.32;
    const dist = headV.distanceTo(gfx.camera.position);
    headV.project(gfx.camera);
    if (headV.z > 1 || Math.abs(headV.x) > 1.1 || Math.abs(headV.y) > 1.1) return null;
    return { x: (headV.x * 0.5 + 0.5) * innerWidth, y: (-headV.y * 0.5 + 0.5) * innerHeight, dist };
  };
  // torneio: salvo no navegador (continua de onde parou); `inTourney` = a luta atual é do torneio
  const T_KEY = 'juizo.tourney', T_BEST = 'juizo.tourney.best';
  const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* modo privado */ } } };
  let tourney: TourneyState | null = parseTourney(store.get(T_KEY));
  let tBest = Number(store.get(T_BEST)) || 0;
  let inTourney = false;
  /** textos da tela de fim desta luta do torneio */
  let tEnd: [string, string, string, boolean] | null = null;
  const saveTourney = () => {
    store.set(T_KEY, JSON.stringify(tourney));
    if (tourney) { tBest = Math.max(tBest, tourney.stage); store.set(T_BEST, String(tBest)); }
    menu.setTourney(tourney, tBest);
  };
  menu.setTourney(tourney, tBest);
  // replay da morte: poses desenhadas dos últimos segundos; ao morrer (fora a execução, que já tem a câmera dela),
  // repete o golpe em câmera lenta de outro ângulo
  const replayBuf = new ReplayBuffer(BONE_COUNT, 5);
  const rpPose = new Float32Array(BONE_COUNT * BONE_F);
  const replayEl = document.createElement('div');
  replayEl.id = 'replay';
  replayEl.className = 'hidden';
  replayEl.innerHTML = '<i class="rp-bar top"></i><i class="rp-bar bot"></i><div class="rp-label">Replay<span>Espaço pula</span></div>';
  document.getElementById('ui')!.appendChild(replayEl);
  let replay: { rt: number; to: number; from: number; victim: number; killer: number; yaw: number } | null = null;
  let replayDue = -1, replayDeath = 0, replayKiller = -1;
  const endReplay = () => { replay = null; replayEl.classList.add('hidden'); };
  const stats = new StatsOverlay();
  if (params.has('stats')) stats.toggle(true);
  const fixedGfx = params.has('fixo');
  const tuner = new PerfTuner(gfx, !presetParam && savedPreset() === null && !shot && !demo && scene !== 'bench');
  // o ajuste automático desceu o preset: sempre avisa (a escolha gravada do jogador não muda; ver autoSavePreset)
  // preset mudou: todos os shaders mudam; o quadro de pré-aquecimento compila tudo de uma vez (não aos poucos, a cada coisa que aparece)
  tuner.onPresetChange = (p) => { warmPending = true; warmModes.reset(); env.applyShadowPreset(); views?.applyPreset(gfx); menu.setPreset(p); hud.toast(`Gráficos: ${PRESETS[p].label} (estava lento; muda em Opções)`, 3); };
  let audio: AudioEngine | null = null;

  const applySettings = (s: Settings) => {
    hud.setSens(s.sensitivity);
    hud.setVolume(s.volume);
    // câmera livre gira mais devagar por padrão (o controle continua em Opções e na pausa)
    input.sensitivity = (s.camMode !== 'classica' ? 0.0015 : 0.0022) * s.sensitivity;
    input.invertY = s.invertY;
    input.guardDir = s.guardMode === 'dir';
    input.freeCam = s.camMode !== 'classica';
    input.free.follow = s.camMode !== 'solta';
    // câmera livre: um pouco mais longe e mais atrás do ombro, para ver em volta
    tp.dist = input.freeCam ? 3.1 : 2.5; tp.shoulder = input.freeCam ? 0.66 : 0.48;
    keyhints.enabled = s.keys !== 'off';
    audio?.setVolume(s.volume);
  };

  // ---------------- partida atual ----------------
  let match!: Match;
  let views!: Views;
  let loading = false;
  /** desenhar o quadro de pré-aquecimento dos shaders (ver Gfx.prewarm) antes do próximo */
  let warmPending = false;
  /** o aquecimento que vem aí é o da prévia do menu: sem tela de carregamento */
  let warmSilent = false;
  /** modos que já compilaram tudo neste preset (a tela de carregamento só aparece neles se demorar) */
  const warmModes = new WarmModes();
  let fxFrozen = false;
  let endAt = -1, cineEndT = -1, restartAt = -1;
  let paused = false, pausedAt = 0, everLocked = false;
  let t = 0;
  let slowT = 0, slowScale = 1, climaxSlowDone = false, redFlash = 0;
  /** aparo/contra-golpe do jogador: zoom curto da câmera e clarão claro na tela (decaem) */
  let punch = 0, glow = 0;
  const baseFov = gfx.camera.fov;
  const bolts: { t: number; i: number }[] = [];
  let lastDuel: MatchCfg | null = null;
  let lastBr: MatchCfg | null = null;
  /** treino guiado: já pediu a próxima lição */
  let lessonNext = false;
  /** BR: quando o jogador morreu / quando a partida acabou (tempo de quadro), e se ele preferiu assistir */
  let brDeadAt = -1, brOverAt = -1, brWatching = false;

  let bakedNight = 0;
  /** Clima da sim para o céu, a névoa e as luzes. */
  const applyWeather = () => {
    const sw = match.sim.weather;
    env.weather.night = sw.night;
    env.weather.rain = sw.rain;
    if (Math.abs(sw.night - bakedNight) > 0.12) { env.bakeEnvMap(); bakedNight = sw.night; }
  };

  /** Etapas do carregamento de uma partida; o peso é proporcional ao tempo medido (scripts/prof-entrada.ts), para a barra andar de modo parecido. */
  const LOAD_STEPS: LoadStep[] = [
    { id: 'mapa', label: 'Forjando o mapa', weight: 8 },
    { id: 'cavaleiros', label: 'Armando os cavaleiros', weight: 2 },
    { id: 'cenario', label: 'Erguendo o cenário', weight: 18 },
    { id: 'luz', label: 'Acendendo as tochas', weight: 4 },
    { id: 'vistas', label: 'Vestindo as armaduras', weight: 6 },
    { id: 'shaders', label: 'Compilando os shaders', weight: 42 },
    { id: 'gpu', label: 'Aquecendo a placa de vídeo', weight: 20 },
  ];
  /** O que o `load` deixou para o primeiro quadro (monta as vistas) e o aquecimento dos shaders que vem logo depois. */
  const warmUp = async () => {
    loading = true;
    try {
      // troca de preset (Opções ou ajuste automático): só os shaders; mostra a tela se ainda não está
      if (!ld.active && !warmSilent) ld.begin([{ id: 'shaders', label: 'Aplicando os gráficos', weight: 2 }, { id: 'gpu', label: 'Aquecendo a placa de vídeo', weight: 1 }], 'Aplicando os gráficos');
      await ld.enter('shaders');
      await gfx.prewarmAsync(views.horses.hiddenRoots(), (done, total) => ld.progress(total ? done / total : 1, total ? `${done}/${total}` : ''), () => ld.enter('gpu'));
      warmModes.finish();
      tuner.settle(performance.now());
    } finally {
      loading = false; warmSilent = false;
      if (ld.active) await ld.done();
      // trocaram a classe da prévia do menu durante o aquecimento: refaz agora
      if (menuReloadPending) { menuReloadPending = false; void reloadMenuPreview(); }
    }
  };

  const load = async (cfg: MatchCfg) => {
    loading = true;
    warmPending = true;
    // trocar a classe da prévia do menu é rápido e já tem o seu aviso; recomeçar a mesma partida (outro boneco, revanche) ou
    // voltar a um modo que já compilou os shaders só mostra a tela se demorar
    const preview = cfg.mode === 'menu' && !!match && match.cfg.mode === 'menu';
    const again = !!match && match.cfg.mode === cfg.mode;
    const warm = warmModes.begin(`${cfg.mode}|${cfg.map ?? ''}|${cfg.mounted ? 'cavalo' : ''}`);
    if (!preview) ld.begin(LOAD_STEPS, cfg.mode === 'menu' ? 'Abrindo o pátio' : 'Preparando a partida', again ? warmModes.delayMs : warm);
    const enter = (id: string, d?: string) => (preview ? Promise.resolve() : ld.enter(id, d));
    try {
      // a tela aparece (e desenha) antes de qualquer trabalho pesado, inclusive soltar a partida anterior
      await enter('mapa');
      gfx.keepShaders(); // os shaders da partida anterior ficam para esta (senão o three apaga e compila tudo de novo)
      if (views) views.dispose();
      if (match) match.dispose();
      // cavalos: a opção do menu (ou ?horses=0/1); online e prints ficam sem, para não mudar a partida dos outros nem as fotos
      cfg.horses ??= params.has('horses') ? params.get('horses') !== '0' : !cfg.seats && !shot && menu.settings.horses !== 'off';
      match = await Match.create(cfg, (id) => enter(id));
      await enter('cenario');
      views = new Views();
      await views.build(gfx, match, (f) => { if (!preview) ld.progress(f); return preview ? Promise.resolve() : nextPaint(); });
      await enter('luz');
      const w = match.sim.world, sw = match.sim.weather;
      if (params.has('wx') && !cfg.seats) { sw.setProgress(Number(params.get('wx'))); sw.driven = true; }
      env.setWorld(views.drawn);
      applyWeather();
      env.bakeEnvMap(); bakedNight = sw.night;
      tp.colliders = [views.wv.group];
      tp.groundAt = views.ground;
      tp.trees = w.trees ?? [];
      if (!audio) {
        audio = new AudioEngine(w, gfx.preset.name === 'baixo' || gfx.preset.name === 'minimo' ? 'low' : 'high');
        applySettings(menu.settings);
        if (navigator.webdriver || params.has('audio')) audio.start();
      } else audio.setWorld(w);
      brDeadAt = -1;
      if (match.sim.br) { brhud.setWorld(w); brOverAt = -1; brWatching = false; brFinal = false; }
      teamHud.show(match.cfg.mode === 'team');
      cine.active = false; slowT = 0; slowScale = 1; redFlash = 0; punch = 0; glow = 0; endAt = -1; cineEndT = -1; restartAt = -1;
      fxFrozen = false; bolts.length = 0; bowTrack = -1; wasLocked = false; turnLeft = 0; softId = -1; tiltHits = tiltGallop = 0;
      window.__juizo.sim = match.sim;
      window.__juizo.match = match;
      const p = match.player;
      if (p) { input.yaw = p.yaw; input.pitch = 0; }
      if (p && (auto || scene === 'menu')) match.autopilot('campeao');
      if (cfg.mode === 'menu') menuSnap = true; else env.fillBoost = 0;
      // no duelo começa travado no adversário (Tab solta)
      const foe = match.foe;
      // (a primeira lição ensina o Tab: começa solta)
      if (((scene === 'lesson' && !match.lesson?.def.unlocked) || (scene === 'duel' && !input.freeCam)) && foe) match.lockTarget = foe.id;
      lessonHud.show(!!match.lesson);
      if (cfg.mounted && cfg.mode === 'duel' && !shot) hud.toast('A cavalo: passe ao lado dele e golpeie na passagem. De frente, ninguém alcança.', 5);
      replayBuf.clear(); endReplay(); replayDue = -1;
      lessonNext = false;
      if (auto && foe) match.lockTarget = foe.id;
      // o primeiro quadro monta as vistas dos cavaleiros e cavalos; só depois os shaders podem ser compilados (warmUp)
      warmSilent = preview;
      if (!preview) await enter('vistas');
    } catch (e) {
      if (!preview) void ld.done();
      throw e;
    } finally { loading = false; }
  };

  /** Fundo do menu: a classe escolhida (a prévia) contra um parceiro de treino que varia. Print do castelo mantém os pares fixos. */
  const menuCfg = (s: number): MatchCfg => {
    if (shot === 'castelo') { const [a, b] = MENU_PAIRS[s % MENU_PAIRS.length]; return { mode: 'menu', seed: s, loadout: a, foe: b, difficulty: 'campeao', ai: 'bot' }; }
    const a = params.get('loadout') ?? menu.settings.loadout;
    const foes = SPARRING.filter((k) => k !== a);
    return { mode: 'menu', seed: s, loadout: LOADOUT_INFO[a] ? a : 'duelist', foe: foes[s % foes.length], difficulty: 'campeao', ai: 'bot', horses: false };
  };
  /** Classe pedida para a prévia, aplicada assim que o cavaleiro puder trocar (de pé, sem agarrão). */
  let menuWant: string | null = null;
  const menuSwap = () => {
    if (!menuWant || !match || match.cfg.mode !== 'menu') { menuWant = null; return; }
    const a = match.sim.knights[0];
    if (!a || a.dead) { menuWant = null; return; }
    if (a.state !== 'stand' || a.execBy >= 0 || a.combat.act === 'hold' || a.combat.act === 'held') return;
    a.reequip(menuWant);
    match.cfg.loadout = menuWant;
    menuWant = null;
  };
  /** Troca a prévia do menu sem sobrepor carregamentos. */
  let menuReloadPending = false;
  const reloadMenuPreview = async () => {
    if (scene !== 'menu') return;
    if (loading) { menuReloadPending = true; return; }
    menu.previewLoading(true);
    seed++;
    await load(menuCfg(seed));
    menu.previewLoading(false);
    if (menuReloadPending) { menuReloadPending = false; void reloadMenuPreview(); }
  };
  const duelCfg = (s: Settings, sd: number): MatchCfg => {
    const want = (params.get('diff') as Difficulty | null) ?? s.difficulty;
    const diff = want in DIFFICULTIES ? want : 'escudeiro';
    const foe = params.get('foe') ?? (s.foe === 'random' ? randomFoe(diff, sd) : s.foe);
    const champion = params.get('champion') ?? undefined;
    return { mode: 'duel', seed: sd, loadout: params.get('loadout') ?? s.loadout, foe, difficulty: diff, ai: 'bot',
      champion: champion && championById(champion) ? champion : undefined,
      // ?mounted: duelo a cavalo direto pela URL (bench/perfil)
      ...(params.has('mounted') && !champion ? { map: 'tiltyard' as const, mounted: true } : {}) };
  };
  const sandboxCfg = (mounted = false): MatchCfg => ({
    mode: shot === 'lineup' ? 'lineup' : 'sandbox', seed,
    loadout: params.get('loadout') ?? (shot || demo ? 'fullplate' : menu.settings.loadout),
    foe: params.get('foe') ?? 'duelist',
    foe2: shot === 'gore' || demo === 'f3' ? params.get('foe2') ?? 'mail' : null,
    difficulty: (params.get('diff') as Difficulty | null) ?? 'cavaleiro',
    ai: (params.get('ai') ?? (shot === 'impact' ? 'guard' : shot || demo ? 'idle' : 'guard')) as DummyMode | 'bot',
    near: shot === 'impact' || shot === 'exec' || shot === 'escudo' || demo === 'f2' || demo === 'f3',
    testProps: (shot && shot !== 'sandbox' && shot !== 'campo') || demo ? 0 : undefined,
    // liça: boneco de cota de malha e parado (sem guarda), para o golpe a galope entrar e contar
    ...(shot === 'escalar' ? { map: (params.get('map') === 'valley' ? 'valley' : 'courtyard') as 'valley' | 'courtyard' } : {}),
    ...(mounted || params.has('mounted') || shot === 'cavalo' ? { map: 'tiltyard' as const, mounted: true, testProps: 0,
      ...(shot ? {} : { foe: params.get('foe') ?? 'mail', ai: (params.get('ai') ?? 'idle') as DummyMode | 'bot' }) } : {}),
  });

  const brCfg = (s: Settings, sd: number): MatchCfg => {
    const diff = (params.get('diff') as Difficulty | null) ?? s.difficulty;
    return {
      mode: 'br', seed: sd, loadout: 'gambeson', foe: 'duelist', difficulty: diff in DIFFICULTIES ? diff : 'cavaleiro', ai: 'bot',
      allBots: params.has('allbots'), count: params.has('count') ? Number(params.get('count')) : undefined,
      zoneScale: params.has('zs') ? Number(params.get('zs')) : undefined,
    };
  };

  /** keep: a conexão continua (voltou à sala depois que a partida em que caiu acabou) */
  const toMenu = async (keep: NetClient | null = null) => {
    scene = 'menu';
    if (net && net !== keep) { net.close(); net = null; menu.setLobby(null); }
    stopRetry(); volta = null;
    netEl.classList.add('hidden'); netCatchEl.classList.add('hidden');
    inTourney = false; banner.hide(); teamHud.show(false);
    brhud.show(false);
    paused = false; loop.paused = false; hud.setPaused(false); hud.show(false); keyhints.hide();
    input.enabled = false; input.clear();
    if (document.pointerLockElement) document.exitPointerLock();
    seed++;
    await load(menuCfg(seed));
    menu.show(true);
  };
  const startDuel = async (cfg: MatchCfg) => {
    scene = 'duel';
    inTourney = !!cfg.champion;
    banner.hide();
    menu.show(false); hud.show(true); hud.hideEnd(); hud.setPaused(false);
    paused = false; loop.paused = false;
    input.enabled = true; input.clear();
    lockPointer(canvas);
    lastDuel = cfg;
    await load(cfg);
    if (!lastDuel.foeName) lastDuel = { ...cfg, foeName: match.foe?.name };
  };
  const startBr = async (cfg: MatchCfg) => {
    scene = 'br';
    menu.show(false); hud.show(true); hud.hideEnd(); hud.setPaused(false); brhud.show(true); brhud.hideResult();
    paused = false; loop.paused = false;
    input.enabled = true; input.clear();
    lockPointer(canvas);
    lastBr = cfg;
    await load(cfg);
  };
  const startTraining = async (mounted = false) => {
    scene = 'sandbox';
    menu.show(false); hud.show(true); hud.hideEnd(); hud.setPaused(false); brhud.show(false);
    paused = false; loop.paused = false;
    input.enabled = true; input.clear();
    lockPointer(canvas);
    seed++;
    await load(sandboxCfg(mounted));
  };
  const lessonCfg = (id: string): MatchCfg => {
    const d = lessonById(id) ?? LESSONS[0];
    return { mode: 'lesson', lesson: d.id, seed, loadout: d.loadout, foe: d.foe, difficulty: 'cavaleiro', ai: 'idle' };
  };
  const startLesson = async (id: string) => {
    scene = 'lesson';
    menu.show(false); hud.show(true); hud.hideEnd(); hud.setPaused(false); brhud.show(false);
    paused = false; loop.paused = false;
    input.enabled = true; input.clear();
    lockPointer(canvas);
    seed++;
    await load(lessonCfg(id));
  };
  let lastTeam: MatchCfg | null = null;
  const teamCfg = (s: Settings, sd: number): MatchCfg => {
    const diff = (params.get('diff') as Difficulty | null) ?? s.difficulty;
    return { mode: 'team', seed: sd, loadout: params.get('loadout') ?? s.loadout, foe: 'duelist', difficulty: diff in DIFFICULTIES ? diff : 'cavaleiro', ai: 'bot',
      teamSize: Number(params.get('size') ?? s.teamSize) || 4, allBots: params.has('allbots') };
  };
  const startTeam = async (cfg: MatchCfg) => {
    scene = 'team';
    menu.show(false); hud.show(true); hud.hideEnd(); hud.setPaused(false); brhud.show(false); banner.hide();
    paused = false; loop.paused = false;
    input.enabled = true; input.clear();
    lockPointer(canvas);
    lastTeam = cfg; inTourney = false;
    await load(cfg);
  };
  // ---------------- online ----------------
  /** Endereço do WebSocket: o campo Servidor do menu, ou o servidor que entregou esta página. */
  const netUrl = (s: Settings): string | null => {
    let a = s.server.trim();
    const https = location.protocol === 'https:';
    if (!a) return `${https ? 'wss' : 'ws'}://${location.host}/ws`;
    if (/^https?:\/\//.test(a)) a = a.replace(/^http/, 'ws');
    if (!/^wss?:\/\//.test(a)) a = `ws://${a}`;
    const u = new URL(a);
    if (!u.port && u.protocol === 'ws:') u.port = String(NET_PORT);
    if (u.pathname === '/' || !u.pathname) u.pathname = '/ws';
    if (https && u.protocol === 'ws:') return null; // página https não pode abrir ws:// (o navegador bloqueia)
    return u.toString();
  };
  const ensureNet = (s: Settings): NetClient | null => {
    if (net && !net.closed) return net;
    if (noRoomServerHere(s.server)) {
      menu.setLobby(null, 'Esta página não tem servidor de salas. Abra o jogo pelo endereço que quem hospeda passou (ex.: http://192.168.0.10:8787) ou preencha o campo Servidor.');
      return null;
    }
    let url: string | null;
    try { url = netUrl(s); } catch { url = null; }
    if (!url) {
      menu.setLobby(null, location.protocol === 'https:' && s.server
        ? 'Por esta página o navegador não deixa entrar em salas. Abra o jogo pelo endereço que quem hospeda passou (ex.: http://192.168.0.10:8787).'
        : 'Endereço do servidor inválido.');
      return null;
    }
    return openNet(url, s, false);
  };
  /** Abre a conexão. back = tentativa de voltar à partida depois de uma queda (a luta antiga segue parada na tela). */
  const openNet = (url: string, s: Settings, back: boolean): NetClient => {
    const c = NetClient.connect(url, s.netName || 'Cavaleiro');
    net = c;
    c.onLobby = (l) => {
      if (scene === 'menu') { menu.setLobby(l, l.running ? 'Tem uma partida rolando: você entra na próxima (revanche ou Começar).' : ''); return; }
      // voltando: o servidor manda a partida antes do saguão; saguão sem partida = a partida em que você caiu acabou
      // e você entrou na sala de novo como quem chega (joga a próxima)
      if (back && !c.startCfg) { stopRetry(); volta = null; void toMenu(c).then(() => menu.open('online')).then(() => menu.setLobby(l, 'A partida em que você caiu acabou: você está na sala de novo e joga a próxima.')); }
    };
    c.onError = (msg) => {
      if (scene === 'menu') { menu.setLobby(c.lobby, msg); return; }
      // a sala recusou a volta (fechou, outra partida começou): não adianta insistir
      if (back && !c.startCfg) { stopRetry(); retry = -1; c.close(); }
      netNote = msg; netNoteT = t;
    };
    c.onStart = (cfg) => {
      retry = 0; stopRetry();
      if (c.code && c.token) {
        volta = { url, code: c.code, tok: c.token, loadout: s.loadout };
        store.set(VOLTA_KEY, JSON.stringify({ ...volta, at: Date.now() }));
      }
      void startOnline(cfg);
    };
    c.onLeft = (name) => { netNote = `${name} caiu; um bot luta no lugar.`; netNoteT = t; };
    c.onBack = (name) => { netNote = `${name} voltou: assume o cavaleiro quando alcançar a partida.`; netNoteT = t; };
    c.onClose = () => {
      if (net !== c) return;
      // na partida a conexão fechada fica: a luta para onde estava e a etiqueta avisa (antes virava uma partida local
      // muda, com os outros humanos parados, e o aviso sumia junto com a etiqueta); caiu sem querer: tenta voltar
      // (vale também caindo enquanto a partida online ainda carrega; fora do menu, toMenu fecha e solta a conexão)
      if (scene !== 'menu') { if (c.dropped && retry >= 0) scheduleRetry(); return; }
      net = null;
      const addr = s.server.trim();
      // o servidor recusou (versão diferente) e fechou: fica o motivo, não "a conexão caiu"
      menu.setLobby(null, c.error && c.connected ? c.error : c.connected ? 'A conexão com o servidor caiu. Crie ou entre na sala de novo.' : addr
        ? `Não consegui falar com o servidor ${addr}. Confira o endereço e se o servidor de quem hospeda está ligado.`
        : 'Não tem servidor neste endereço. Preencha o campo Servidor com o endereço que quem hospeda passou (ex.: 192.168.0.10:8787).');
    };
    return c;
  };
  function stopRetry() { if (retryTimer) clearTimeout(retryTimer); retryTimer = null; }
  /** Próxima tentativa de voltar à partida (até RECONNECT_TRIES; depois Esc → Reconectar). */
  function scheduleRetry() {
    stopRetry();
    if (!volta || retry < 0) return;
    if (retry >= RECONNECT_TRIES) { retry = -1; return; }
    const wait = RECONNECT_WAIT[Math.min(retry, RECONNECT_WAIT.length - 1)];
    retry++;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!volta || scene === 'menu') return;
      openNet(volta.url, menu.settings, true).join(volta.code, volta.loadout, volta.tok);
    }, wait * 1000);
  }
  /** Esc → Reconectar (ou R na tela de fim): tenta de novo desde o começo. */
  const reconnectNow = () => {
    if (!volta) { void toMenu(); return; }
    net?.close();
    retry = 0; scheduleRetry();
    resume();
  };
  /** Ficha guardada da última partida online (recarregar a página no meio dela: Entrar com o mesmo código volta). */
  const savedVolta = (code: string): string | undefined => {
    try {
      const v = JSON.parse(store.get(VOLTA_KEY) ?? 'null') as { code?: string; tok?: string; at?: number } | null;
      return v && v.code === code && typeof v.tok === 'string' && Date.now() - (v.at ?? 0) < 60 * 60 * 1000 ? v.tok : undefined;
    } catch { return undefined; }
  };
  menu.onNetCreate = (s) => {
    const c = ensureNet(s);
    if (!c) return;
    menu.setLobby(null, 'Conectando…');
    const mode = (['duel', 'team', 'br'].includes(s.netMode) ? s.netMode : 'duel') as NetMode;
    c.create({ mode, difficulty: s.difficulty, teamSize: Number(s.teamSize) || 4, count: 16, horses: s.horses !== 'off' }, s.loadout);
  };
  menu.onNetJoin = (s, code) => {
    if (!/^[A-Z]{4}$/.test(code)) { menu.setLobby(null, 'O código tem quatro letras.'); return; }
    const c = ensureNet(s);
    if (!c) return;
    menu.setLobby(null, 'Conectando…');
    c.join(code, s.loadout, savedVolta(code));
  };
  // aba escondida: o navegador para o jogo; solta as teclas no servidor na hora (senão o cavaleiro seguia andando e cortando)
  document.addEventListener('visibilitychange', () => { if (document.hidden && online()) net!.release(); });
  menu.onNetStart = () => net?.send({ t: 'start' });
  menu.onNetTeam = () => { const l = net?.lobby; const me = l?.players[l.you]; if (me) net!.send({ t: 'team', team: me.team ? 0 : 1 }); };
  menu.onNetLeave = () => { net?.close(); net = null; menu.setLobby(null); };
  menu.onNetReady = (on) => net?.setReady(on);
  menu.onNetLoadout = (lo) => net?.setLoadout(lo);
  /** O servidor mandou montar a partida: mesma cfg (seed, assentos) que ele e os outros usam. */
  const startOnline = async (cfg: MatchCfg) => {
    scene = cfg.mode === 'team' ? 'team' : cfg.mode === 'br' ? 'br' : 'duel';
    inTourney = false;
    menu.show(false); hud.show(true); hud.hideEnd(); hud.setPaused(false); banner.hide();
    brhud.show(cfg.mode === 'br'); brhud.hideResult();
    paused = false; loop.paused = false;
    input.enabled = true; input.clear();
    lockPointer(canvas);
    netNote = ''; netEl.classList.remove('hidden');
    await load(cfg);
    net?.ready();
  };
  /** Etiqueta da sala (e o aviso se o estado local divergir do servidor). */
  const netLabel = () => {
    if (!online()) { netEl.classList.add('hidden'); return; }
    const c = net!, bad = c.desyncAt >= 0;
    // servidor mudo no meio da luta (cabo, Wi-Fi caiu sem fechar a conexão): conta como queda e tenta voltar. Só com o
    // jogo rodando liso há 5 s: depois de um engasgo longo (shader compilando) as mensagens ainda estão na fila
    const now = performance.now();
    if (now - netFrameAt > 500) netSmooth = now;
    netFrameAt = now;
    if (!c.closed && c.stepped > 0 && !match.result && !c.catching && c.lastRecv && now - c.lastRecv > 5000 && now - netSmooth > 5000) c.drop();
    const down = c.closed && !c.startCfg ? c : null; // tentativa de voltar ainda sem resposta
    const note = c.dropped || down
      ? retry < 0 ? `<br>${netNote && t - netNoteT < 12 ? `${netNote}<br>` : ''}Não consegui voltar à partida. Esc → Reconectar, ou Menu principal.`
        : `<br>A conexão com o servidor caiu: tentando voltar à partida (${Math.max(1, retry)} de ${RECONNECT_TRIES})…`
      : !c.startCfg ? '<br>Voltando à partida…'
      : netNote && t - netNoteT < 6 ? `<br>${netNote}` : '';
    netCatchEl.classList.toggle('hidden', !c.catching);
    if (c.catching) netCatchEl.textContent = `${c.catchKind === 'volta' ? 'Reconectando' : 'Alcançando a partida'}… ${Math.floor(c.catchProgress * 100)}%`;
    netEl.classList.remove('hidden');
    netEl.classList.toggle('warn', bad);
    // atraso: ida e volta medida + fila do servidor + pré-carga (o que separa o clique do golpe na tela)
    const d = c.delayMs, ping = d < 0 ? '' : ` · atraso ${d} ms`;
    netEl.innerHTML = `Online · sala <b>${c.lobby?.code ?? c.code}</b>${ping}${c.buffered > c.target + 8 ? ' · alcançando o servidor' : ''}`
      + (bad ? `<br>Esta partida divergiu do servidor no passo ${c.desyncAt}: o que você vê pode não ser o que os outros veem. Recarregue a página (Ctrl+F5) e entre de novo.` : '') + note;
  };

  const tourneyBout = async () => {
    if (!tourney || tourney.over) { tourney = newTourney(tourney?.loadout ?? menu.settings.loadout); saveTourney(); }
    const c = currentChampion(tourney)!;
    seed++;
    await startDuel({ mode: 'duel', seed, loadout: tourney.loadout, foe: c.loadout, difficulty: 'campeao', ai: 'bot', champion: c.id });
    banner.show(c, tourney.stage, tourney.chances);
  };
  const rematch = () => {
    if (online() && net!.closed) { if (volta) reconnectNow(); else void toMenu(); return; }
    if (online()) { net!.send({ t: 'again' }); netNote = 'Pedindo outra partida…'; netNoteT = t; return; }
    if (scene === 'duel' && inTourney) {
      // depois de vencer o chefe, R volta ao menu; senão a próxima luta (ou a mesma, se perdeu)
      if (tourney?.won) void toMenu(); else void tourneyBout();
      return;
    }
    if (scene === 'team') { seed++; void startTeam({ ...(lastTeam ?? teamCfg(menu.settings, seed)), seed }); return; }
    if (scene === 'br') { seed++; void startBr({ ...(lastBr ?? brCfg(menu.settings, seed)), seed }); return; }
    // treino e lição recomeçam o que estava (antes caía no último duelo)
    if (scene === 'sandbox') { void startTraining(!!match.cfg.mounted); return; }
    if (scene === 'lesson') { void startLesson(match.cfg.lesson ?? LESSONS[0].id); return; }
    if (lastDuel) void startDuel({ ...lastDuel, seed: lastDuel.seed + 1 });
  };
  /** BR: fecha a tela de resultado e continua assistindo. */
  const brWatch = () => {
    brWatching = true; brhud.hideResult();
    input.enabled = true; input.clear();
    lockPointer(canvas);
  };
  const pause = () => {
    if (paused || hud.endVisible || brhud.resultVisible || loading) return;
    paused = true; pausedAt = performance.now();
    loop.paused = !online(); hud.setPaused(true); // online a partida não para: o servidor segue
    hud.setRestart(online() ? (net!.closed && volta ? 'Reconectar' : null) : scene === 'duel' && inTourney ? null
      : scene === 'br' ? 'Nova partida' : scene === 'team' ? 'Nova batalha' : scene === 'sandbox' ? 'Recomeçar o treino' : scene === 'lesson' ? 'Recomeçar a lição' : 'Recomeçar o duelo');

    hud.setSkip(scene === 'lesson' && !!match.lesson);
    hud.setPreset(gfx.preset.name as PresetName);
    input.enabled = false; input.clear();
  };
  const resume = () => {
    if (!paused) return;
    paused = false; loop.paused = false; hud.setPaused(false);
    input.enabled = true; input.clear();
    if (document.pointerLockElement !== canvas) lockPointer(canvas);
  };

  menu.onDuel = (s, mounted) => { seed++; void startDuel({ ...duelCfg(s, seed), ...(mounted ? { map: 'tiltyard' as const, mounted: true } : {}) }); };
  menu.onTeam = (s) => { seed++; void startTeam(teamCfg(s, seed)); };
  menu.onTourney = (fresh) => {
    if (fresh || !tourney || tourney.over) { tourney = newTourney(menu.settings.loadout); saveTourney(); }
    void tourneyBout();
  };
  menu.onTraining = (_s, mounted) => void startTraining(mounted);
  menu.onLesson = (id) => void startLesson(id);
  menu.onBr = (s) => { seed++; void startBr(brCfg(s, seed)); };
  brhud.onNew = rematch;
  brhud.onMenu = () => void toMenu();
  brhud.onWatch = brWatch;
  menu.onPreset = (p) => { warmPending = true; warmModes.reset(); tuner.cancel(); choosePreset(p); gfx.setPreset(p); env.applyShadowPreset(); views?.applyPreset(gfx); };
  menu.onSettings = (st) => {
    applySettings(st);
    // prévia: o cavaleiro ao fundo passa a ser a classe escolhida
    if (scene === 'menu' && match && match.cfg.mode === 'menu' && match.cfg.loadout === st.loadout) menuWant = null;
    if (scene === 'menu' && match && match.cfg.mode === 'menu' && match.cfg.loadout !== st.loadout) {
      // troca rápida: o mesmo cavaleiro veste a outra classe (sem recarregar o pátio); caído ou agarrado, espera levantar
      const a = match.sim.knights[0];
      if (a && !a.dead && !loading && LOADOUT_INFO[st.loadout]) { menuWant = st.loadout; menuSwap(); }
      else void reloadMenuPreview();
    }
  };
  hud.onRematch = rematch;
  hud.onMenu = () => void toMenu();
  hud.onResume = resume;
  hud.onPreset = (p) => { menu.setPreset(p); menu.onPreset(p); };
  hud.onSkip = () => {
    const L = match.lesson; if (!L || scene !== 'lesson') return;
    const i = LESSONS.indexOf(L.def);
    lessonNext = true;
    if (i >= LESSONS.length - 1) void toMenu(); else void startLesson(LESSONS[i + 1].id);
  };
  hud.onSens = (v) => menu.setSensitivity(v);
  hud.onVolume = (v) => menu.setVolume(v);
  applySettings(menu.settings);

  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === canvas;
    if (locked) { everLocked = true; if (paused) resume(); }
    // o painel de saque solta o mouse de propósito (não é pausa)
    else if ((scene === 'duel' || scene === 'sandbox' || scene === 'br' || scene === 'lesson' || scene === 'team') && everLocked && !shot && !demo && !invPanel.visible) pause();
  });
  window.addEventListener('keydown', (e) => {
    if (scene === 'menu' || shot) return;
    if (replay && (e.code === 'Space' || e.code === 'Escape' || e.code === 'Enter')) { endReplay(); return; }
    if (hud.endVisible || brhud.resultVisible) {
      if (e.code === 'KeyR') rematch();
      else if (e.code === 'Escape') void toMenu();
      else if (e.code === 'Space' && brhud.resultVisible && !match.sim.br?.over) brWatch();
      return;
    }
    if ((scene === 'br' || scene === 'team') && e.code === 'Space' && (!match.player || match.player.dead) && !paused) match.nextSpectate();
    if (e.code === 'Escape') {
      if (!paused) pause();
      else if (!document.pointerLockElement && performance.now() - pausedAt > 350) resume();
    }
  });
  // o navegador só deixa tocar depois de um gesto
  const unlock = () => audio?.start();
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);

  // ---------------- passo da sim ----------------
  const benchSeconds = Number(params.get('benchSeconds') ?? 12);
  const benchFrames: number[] = [];
  let benchT = 0;
  /** passos online dados neste quadro (teto por quadro: ver o step) */
  let netFrameSteps = 0;
  const NET_FRAME_STEPS = 12;
  const step = () => {
    if (loading || !match) return;
    const m = match, p = m.player;
    let frame: InputFrame | null = null;
    if (p && (scene === 'duel' || scene === 'sandbox' || scene === 'br' || scene === 'lesson' || scene === 'team') && !m.autopiloted && !p.dead) {
      // arco na mão: sem a trava do corpo a corpo (a mira é sempre o centro da tela). Tab segue o alvo: a câmera acompanha
      // o inimigo do centro da tela e o mouse continua mexendo a mira em volta dele (queda, adiantar); sem ninguém, vira para trás
      if (p.combat.ranged && m.lockTarget >= 0) m.lockTarget = -1;
      if (!p.combat.ranged || (bowTrack >= 0 && (m.sim.knights[bowTrack].dead || m.sim.knights[bowTrack].distanceTo(p) > BOW_TRACK_MAX))) bowTrack = -1;
      if (input.lockToggle && p.combat.ranged) {
        input.lockToggle = false;
        if (bowTrack >= 0) bowTrack = -1;
        else {
          const foes = lockCands(m.sim, p, BOW_TRACK_MAX);
          const i = lockPick(p.pos.x, p.pos.z, input.yaw, foes, BOW_TRACK_MAX);
          if (i >= 0) { bowTrack = foes[i].id; bowSt.offYaw = bowSt.offPitch = 0; bowSt.setYaw = input.yaw; bowSt.setPitch = input.pitch; } else turnLeft = Math.PI;
        }
      }
      if (input.lockSwitch && bowTrack >= 0) {
        const foes = lockCands(m.sim, p, BOW_TRACK_MAX);
        const i = lockSwitch(p.pos.x, p.pos.z, input.yaw, foes, foes.findIndex((k) => k.id === bowTrack), input.lockSwitch, BOW_TRACK_MAX);
        if (i >= 0) { bowTrack = foes[i].id; bowSt.offYaw = bowSt.offPitch = 0; }
        input.lockSwitch = 0;
      }
      if (input.lockToggle) {
        input.lockToggle = false;
        if (m.lockTarget >= 0) m.lockTarget = -1;
        else {
          // quem está no centro da tela primeiro; sem ninguém, a câmera volta para as costas do cavaleiro (montado, mais longe)
          const range = p.mount >= 0 ? MOUNT_TAB_RANGE : 14;
          const foes = lockCands(m.sim, p, range);
          const i = lockPick(p.pos.x, p.pos.z, input.yaw, foes, range);
          m.lockTarget = i >= 0 ? foes[i].id : -1;
          if (i < 0) turnLeft = Math.PI;
        }
      }
      if (input.lockSwitch) {
        if (m.lockTarget >= 0) {
          const range = p.mount >= 0 ? MOUNT_TAB_RANGE : 14;
          const foes = lockCands(m.sim, p, range);
          const cur = foes.findIndex((k) => k.id === m.lockTarget);
          const i = lockSwitch(p.pos.x, p.pos.z, input.yaw, foes, cur, input.lockSwitch, range);
          if (i >= 0) m.lockTarget = foes[i].id;
        }
        input.lockSwitch = 0;
      }
      if (m.lockTarget >= 0 && m.sim.knights[m.lockTarget].dead) m.lockTarget = -1;
      if (!input.targetLocked && m.lockTarget >= 0) input.lockAim = 0;
      input.targetLocked = m.lockTarget >= 0;
      if (p) { meInfo.yaw = p.yaw; meInfo.state = p.state; meInfo.busy = p.combat.act !== 'none'; input.me = meInfo; } else input.me = null;
      frame = input.sample(m.lockTarget);
      if (demo) demoInput(demo, m.simT, p, frame);
    }
    if (net && m.cfg.seats) {
      // voltando de uma queda (ou muito para trás): refaz a partida sem desenhar, fora do ritmo dos quadros
      if (net.catching) { catchPump(); return; }
      // online: manda a sua entrada e dá os passos que o servidor já mandou (com as entradas de todos)
      net.sendInput(frame ?? neutralInput(p?.yaw ?? 0));
      // no máximo NET_FRAME_STEPS passos por quadro: atrasado, o loop chama isto até 5 vezes por quadro e cada chamada
      // andava até 10 passos (50 passos num quadro só: PC fraco travava ainda mais); o resto fica na fila para o próximo
      if (netFrameSteps < NET_FRAME_STEPS) for (let n = Math.min(net.due(), NET_FRAME_STEPS - netFrameSteps); n > 0; n--) { m.stepNet(net.next()!); net.check(m.sim); netFrameSteps++; }
      return;
    }
    m.step(frame, (mm) => {
      const sim = mm.sim, simT = mm.simT;
      if (demo === 'f3' && p) {
        const [, foe, foe2] = sim.knights;
        if (Math.abs(simT - 2.0) < 1 / 120 && foe2) foe2.sever(B.ThighL, p.id, { x: 0, y: 0, z: 1 }, foe2.body.pos[B.ThighL], 18);
        if (Math.abs(simT - 4.3) < 1 / 120 && foe.state === 'stand') foe.fall(3);
      }
      if (scene === 'bench') for (const k of sim.knights) { const f = mm.inputs[k.id]; f.moveZ = Math.sin(simT * 0.5 + k.id) > 0 ? 1 : 0; f.yaw = k.id + simT * 0.3; }
    });
  };

  // Alcance da reconexão: pedaços de ~40 ms de sim, devolvendo a vez ao navegador entre eles (mensagens da rede, o aviso
  // na tela). Não depende do requestAnimationFrame: com a tela lenta (ou o render parado) alcançaria devagar demais.
  let catching = false;
  const catchCh = new MessageChannel();
  catchCh.port1.onmessage = () => {
    const c = net, m = match;
    if (!c || !c.catching || loading || !m?.cfg.seats) { catching = false; return; }
    c.fastForward(m, 40);
    catchCh.port2.postMessage(0);
  };
  const catchPump = () => { if (!catching) { catching = true; catchCh.port2.postMessage(0); } };

  /** Inimigos vivos a até 14 m (candidatos a trava), com x/z para a escolha pelo centro da tela. */
  const lockCands = (sim: { knights: Knight[] }, p: Knight, range = 14) => {
    const out: { id: number; x: number; z: number }[] = [];
    for (const k of sim.knights) if (k !== p && !k.dead && !p.isAlly(k) && k.distanceTo(p) < range) out.push({ id: k.id, x: k.pos.x, z: k.pos.z });
    return out;
  };
  /** Tab sem ninguém por perto: falta girar (rad) para olhar para trás */
  let turnLeft = 0, runFov = 0, softId = -1, lootSeen = false;
  /** arco: alvo seguido pelo Tab (-1 = nenhum) e o desvio da mira em volta dele que o mouse escolhe */
  let bowTrack = -1;
  /** o último quadro da câmera tinha alvo travado */
  let wasLocked = false;
  const bowSt: BowTrack = { offYaw: 0, offPitch: 0, setYaw: 0, setPitch: 0 };
  const BOW_TRACK_MAX = BOW_TAB_RANGE;
  /** liça a cavalo (treino): acertos no boneco e quantos a galope (painel de orientação) */
  let tiltHits = 0, tiltGallop = 0;
  const slow = (sec: number, scale: number) => {
    // online o tempo não pode parar (a sim anda no passo do servidor): o impacto vira um soco curto do FOV no lugar da pausa
    if (online()) { punch = Math.max(punch, onlineHitPunch(sec, scale)); return; }
    if (scale <= slowScale || slowT <= 0) { slowT = Math.max(slowT, sec); slowScale = scale; }
  };
  const camV = new THREE.Vector3();
  /** Reação aos eventos: tremor, câmera lenta curta, execução em câmera de cinema, raios, sangue, sons. */
  const react = () => {
    const evq = match.pending;
    const pid = match.player?.id ?? -1;
    const watch = scene === 'menu' ? -2 : pid;
    for (const e of evq) {
      // liça a cavalo (treino): acertos no boneco, e quantos a galope
      if (e.type === 'hit' && e.attacker === pid && !e.deflected && e.damage > 1 && scene === 'sandbox' && match.cfg.mounted) {
        tiltHits++;
        const mh = match.player && match.player.mount >= 0 ? match.sim.horses[match.player.mount] : null;
        if (mh && mh.gait === 3) tiltGallop++;
      }
      if (e.type === 'thunder') { bolts.push({ t, i: e.intensity }); continue; }
      if (e.type === 'execution') {
        // cinema só para quem executa, quem é executado ou quem já está só assistindo (morto, menu); quem está vivo
        // lutando perto não perde a câmera nem o controle
        const watching = !match.player || match.player.dead || scene === 'menu';
        const near = watching && gfx.camera.position.distanceTo(camV.set(e.pos.x, e.pos.y, e.pos.z)) < 14;
        if (e.knight === pid || e.victim === pid || near) {
          cine.start(match.sim, e.knight, e.victim, e.pos, e.duration, e.kind === 'decap' ? EXEC.decap.climax : EXEC.dagger.climax, gfx.camera.position, e.kind === 'decap');
          climaxSlowDone = false;
        }
        continue;
      }
      if (e.type === 'death' && e.knight === pid && e.cause !== 'execution' && (scene === 'duel' || scene === 'br' || scene === 'team') && !shot) {
        replayDue = t + 1.3; replayDeath = match.simT; replayKiller = e.killer;
      }
      if (watch < -1) continue;
      if (e.type === 'hit' && (e.attacker === pid || e.victim === pid)) {
        // tremor e pausa do impacto crescem com o dano (golpe fraco quase não para, o forte "pesa")
        const dmg = e.deflected ? 0 : Math.max(0, e.damage);
        tp.shake = Math.min(1.2, tp.shake + (e.heavy ? 0.9 : e.deflected ? 0.35 : 0.32 + Math.min(0.45, dmg / 30)) + (e.riposte && !e.deflected ? 0.3 : 0));
        if (e.riposte && !e.deflected && e.damage > 4) { slow(0.2, 0.14); if (e.attacker === pid) punch = Math.max(punch, 0.8); }
        else if (e.heavy) slow(0.13, 0.12);
        else if (e.deflected) slow(0.05, 0.3);
        else slow(0.045 + Math.min(0.06, dmg * 0.003), Math.max(0.17, 0.3 - dmg * 0.005));
        if (e.attacker === pid && input.freeCam) hud.hitMark(e.deflected ? 'def' : e.heavy || dmg >= 18 ? 'big' : 'hit');
      } else if (e.type === 'arrowStick' && e.what === 'glance' && input.freeCam && arrowOwner(e.arrow) === pid) {
        // flecha que resvalou na placa: quem atirou vê o marcador cinza (antes não via nada)
        hud.hitMark('def');
      } else if (e.type === 'horseHit' && e.attacker === pid && input.freeCam) {
        hud.hitMark('hit');
      } else if (e.type === 'parry' && (e.knight === pid || e.victim === pid)) {
        // aparo: câmera lenta, zoom curto e clarão; o perfeito segura mais
        tp.shake = Math.min(1.2, tp.shake + (e.perfect ? 0.55 : 0.35));
        slow(e.perfect ? 0.3 : 0.16, e.perfect ? 0.1 : 0.2);
        if (e.knight === pid) { punch = Math.max(punch, e.perfect ? 1 : 0.55); glow = Math.max(glow, e.perfect ? 1 : 0.5); }
        else { redFlash = Math.min(1, redFlash + 0.15); if (input.freeCam) hud.hitMark('def'); }
      } else if (e.type === 'clash' && (e.a === pid || e.b === pid) && !e.parry) {
        tp.shake = Math.min(1.2, tp.shake + 0.3);
        slow(0.05, 0.35);
      } else if (e.type === 'kick' && (e.knight === pid || e.victim === pid)) tp.shake = Math.min(1.2, tp.shake + 0.5);
      else if (e.type === 'grab' && e.ok && (e.knight === pid || e.victim === pid)) {
        // agarrão: tranco curto; quem foi pego vê vermelho
        tp.shake = Math.min(1.2, tp.shake + 0.4);
        slow(0.08, 0.3);
        if (e.knight === pid) punch = Math.max(punch, 0.4); else redFlash = Math.min(1, redFlash + 0.2);
      } else if (e.type === 'grapple' && e.ok && (e.knight === pid || e.victim === pid) && e.move !== 'release') {
        const big = e.move === 'throw' || e.move === 'pommel';
        tp.shake = Math.min(1.2, tp.shake + (big ? 0.8 : 0.45));
        slow(big ? 0.22 : 0.1, big ? 0.14 : 0.25);
        if (e.knight === pid) punch = Math.max(punch, big ? 0.8 : 0.45);
      }
      if (e.type === 'horse' && (e.what === 'trample' || e.what === 'crash' || e.what === 'stomp') && match.sim.horses[e.horse]?.rider === pid) {
        // atropelo e coice do seu cavalo: tranco forte e um instante de câmera lenta
        tp.shake = Math.min(1.2, tp.shake + (e.what === 'stomp' ? 0.5 : 0.85));
        if (e.what === 'trample') { slow(0.16, 0.25); punch = Math.max(punch, 0.6); }
      } else if (e.type === 'mount' && e.thrown && e.knight === pid) {
        tp.shake = Math.min(1.2, tp.shake + 1); slow(0.3, 0.3); redFlash = Math.min(1, redFlash + 0.3);
      }
      if (e.type === 'hit' && e.victim === pid && !e.deflected && e.damage > 3) redFlash = Math.min(1, redFlash + e.damage / 40);
    }
    views.fx.onEvents(evq);
    views.gore.screenScale = cine.active ? 0.35 : 1;
    views.gore.onEvents(evq, gfx.camera.position, pid, t);
    audio?.onEvents(evq, match.sim, gfx.camera.position);
    hud.onEvents(evq, pid, match.player);
    brhud.onEvents(evq, match.sim, pid);
    invPanel.onEvents(evq, pid);
    evq.length = 0;
  };

  let lastBlur = '';
  /** Efeitos de tela do jogador: zumbido do golpe no elmo (visão turva), vida baixa, flash vermelho. */
  const screenFx = (dt: number, p: Knight | null) => {
    const ring = p && !p.dead ? Math.min(1, p.ring / 2.5) : 0; // o morto não baixa o zumbido na sim: a tela ficava turva
    const low = !p || p.dead ? 0 : Math.max(0, 1 - p.hp / 40);
    redFlash = Math.max(0, redFlash - dt * 2.2);
    gfx.fx.blur = ring;
    gfx.fx.vignette = Math.min(1, ring * 0.6 + low * 0.7);
    gfx.fx.desat = Math.min(0.8, low * 0.55 + ring * 0.3);
    gfx.fx.redFlash = Math.min(1, redFlash + low * 0.25);
    punch = Math.max(0, punch - dt * 3.2);
    glow = Math.max(0, glow - dt * 2.6);
    const fov = baseFov * (1 - 0.075 * Math.sin(Math.min(1, punch) * Math.PI * 0.5)) * (1 + 0.07 * runFov);
    if (Math.abs(gfx.camera.fov - fov) > 1e-3) { gfx.camera.fov = fov; gfx.camera.updateProjectionMatrix(); }
    gfx.fx.dofFocus = cine.active ? cine.focus : 0;
    const b = ring > 0.02 ? `blur(${(ring * 3.2).toFixed(1)}px)` : '';
    if (b !== lastBlur) { canvas.style.filter = b; lastBlur = b; }
  };

  /** Raio: dois clarões (o segundo menor) e a luz caindo; o trovão vem depois, pelo áudio. */
  const forcedFlash = Number(params.get('flash') ?? 0);
  const lightning = () => {
    let L = forcedFlash;
    for (let i = bolts.length - 1; i >= 0; i--) {
      const a = t - bolts[i].t;
      if (a > 1.5) { bolts.splice(i, 1); continue; }
      const k = bolts[i].i;
      L += k * Math.exp(-a * 16) + (a > 0.11 ? k * 0.7 * Math.exp(-(a - 0.11) * 9) : 0) + (a > 0.3 ? k * 0.25 * Math.exp(-(a - 0.3) * 20) : 0);
    }
    return Math.min(1.4, L);
  };

  let brHint: ReturnType<NonNullable<Match['sim']['br']>['hint']> = null, brHintT = 0, brFinal = false;
  /** Painel do adversário no BR: o travado, senão o inimigo vivo mais perto (até 9 m). */
  const brFoe = (me: Knight | null): Knight | null => {
    if (!me) return null;
    if (match.lockTarget >= 0 && !match.sim.knights[match.lockTarget].dead) return match.sim.knights[match.lockTarget];
    let best: Knight | null = null, bd = 9;
    for (const k of match.sim.knights) if (k !== me && !k.dead && !me.isAlly(k)) { const d = k.distanceTo(me); if (d < bd) { bd = d; best = k; } }
    return best;
  };
  const focus = new THREE.Vector3(), lockPos = new THREE.Vector3(), mid = new THREE.Vector3();
  const keys = new Set<string>();
  window.addEventListener('keydown', (e) => keys.add(e.code));
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  /** Caminho de câmera do bench no vale: vila (os 16 cavaleiros) → campos → floresta → castelo. */
  const BENCH_PATH = [[188, 6, -58], [205, 4, -28], [140, 8, 20], [-60, 10, 70], [-170, 5, 45], [-225, 4, 25], [-110, 9, 120], [-20, 7, 175], [0, 6, 205]];
  const benchPath = (u: number) => {
    const P = BENCH_PATH, n = P.length - 1, f = Math.min(0.9999, Math.max(0, u)) * n, i = Math.floor(f), k = f - i;
    const cr = (a: number, b: number, c: number, d: number, t: number) => 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
    const g = (j: number) => P[Math.max(0, Math.min(n, j))];
    const at = (t: number, o: number) => cr(g(i - 1)[o], g(i)[o], g(i + 1)[o], g(i + 2)[o], t);
    const x = at(k, 0), z = at(k, 2);
    gfx.camera.position.set(x, views.ground(x, z) + at(k, 1), z);
    const x2 = at(Math.min(1, k + 0.15), 0), z2 = at(Math.min(1, k + 0.15), 2);
    gfx.camera.lookAt(i === 0 && k < 0.5 ? 200 : x2 + (x2 - x) * 3, views.ground(x, z) + 2, i === 0 && k < 0.5 ? -40 : z2 + (z2 - z) * 3);
  };
  const camFwd = new THREE.Vector3(), camUp = new THREE.Vector3(), proj = new THREE.Vector3();
  const thProj = new THREE.Vector3();
  /** Golpe vindo no jogador para o aviso do HUD: linha, tempo até chegar e onde está o atacante na tela. */
  const threatView = (p: Knight | null) => {
    if (!p || p.dead || p.state !== 'stand' || cine.active || hud.endVisible || brhud.resultVisible || paused) return null;
    let id = p.combat.threatId, grab = false;
    if (id < 0) {
      // agarrão armando perto: anel tracejado (dá tempo de recuar ou golpear)
      for (const o of match.sim.knights) if (o !== p && !o.dead && o.combat.act === 'grab' && o.combat.phase === 'wind' && o.distanceTo(p) < 1.9) { id = o.id; grab = true; break; }
      if (id < 0) return null;
    }
    const a = match.sim.knights[id];
    const eta = grab ? Math.max(0, a.combat.dur - a.combat.t) : a.combat.impactEta();
    if (eta < 0 || eta > 1.2) return null;
    let x = window.innerWidth / 2, y = window.innerHeight / 2;
    const c = views.kv.bonePos(id, B.Chest);
    if (c) {
      thProj.copy(c).project(gfx.camera);
      if (thProj.z < 1 && Math.abs(thProj.x) < 0.95 && Math.abs(thProj.y) < 0.95) { x = (thProj.x * 0.5 + 0.5) * window.innerWidth; y = (-thProj.y * 0.5 + 0.5) * window.innerHeight; }
    }
    return { x, y, eta, grab, ...attackLine(a.combat) };
  };
  /** Inimigo para o painel de teclas: o travado, senão o mais perto (até 25 m; com arma de tiro, o alcance do Tab). */
  const hintFoe = (p: Knight, lock: number): Knight | null => {
    if (lock >= 0 && !match.sim.knights[lock].dead) return match.sim.knights[lock];
    let best: Knight | null = null, bd = p.combat.ranged ? BOW_TAB_RANGE : p.mount >= 0 ? MOUNT_TAB_RANGE : 25;
    for (const o of match.sim.knights) if (o !== p && !o.dead && !p.isAlly(o)) { const d = o.distanceTo(p); if (d < bd) { bd = d; best = o; } }
    return best;
  };
  let tv: ReturnType<typeof threatView> = null;
  /** botões do jogador no quadro anterior (borda para o aviso de fôlego) */
  let lastBtns = 0;
  let xhair: { label: string; on: boolean; reach: boolean } | null = null;
  const aimBodies: AimBody[] = [];
  const aimIds: number[] = [];
  let si = -1;
  const aimDir = new THREE.Vector3();
  const bowM = { x: 0, y: 0, z: 0 }, bowAng = { yaw: 0, pitch: 0 };
  const aimHit: AimHit = { t: 0, knight: null, onTarget: false };
  /** régua de queda da mira (px do centro) e quanto a mira treme */
  let xhDrop: { x: number; y: number; d: number }[] | null = null, xhShake = 0, thruUntil = -1;
  const dropTicks = [0, 1, 2, 3, 4, 5].map(() => ({ x: 0, y: 0, d: 0 })), dropOut: typeof dropTicks = [];
  const dropBl: Ballistics = { speed: 0, gravity: 0, zero: 0 };
  const dropP = new THREE.Vector3();
  const DROP_D = [50, 60, 70, 80, 100, 120];
  const ownFlying = (id: number) => { for (const a of match.sim.arrows.list) if (a.owner === id && a.state === 'fly' && a.t < 2.5) return true; return false; };
  const arrowOwner = (id: number) => { for (const a of match.sim.arrows.list) if (a.id === id) return a.owner; return -1; };
  // dica de antecipação (arco, besta, brasa): quem, o ponto onde mirar (desvio do peito suavizado) e o quanto aparece
  const leadA = leadAim0(), leadOff = { x: 0, y: 0, z: 0 }, leadP = { x: 0, y: 0, z: 0 };
  let leadId = -1, leadShow = 0, leadWant = 0;
  /** Alvo da dica: o seguido com Tab; senão o da mira (sob ela ou rente, como aimCast escolhe); senão o mesmo de antes
   *  enquanto a mira está perto do ponto previsto (o jogador levou a mira até a marca, longe do corpo). */
  const pickLead = (p: Knight, ah: AimHit, c: THREE.Vector3, d: THREE.Vector3): Knight | null => {
    const ks = match.sim.knights;
    let k: Knight | null = bowTrack >= 0 ? ks[bowTrack] : ah.knight;
    if (!k && leadId >= 0 && ks[leadId]) {
      const cx = leadP.x - c.x, cy = leadP.y - c.y, cz = leadP.z - c.z, al = cx * d.x + cy * d.y + cz * d.z;
      if (al > 1 && al < ah.t + 2) {
        const ex = cx - d.x * al, ey = cy - d.y * al, ez = cz - d.z * al;
        if (Math.sqrt(ex * ex + ey * ey + ez * ez) < Math.max(1, al * 0.07)) k = ks[leadId];
      }
    }
    if (!k || k === p || k.dead || p.isAlly(k) || k.distanceTo(p) > 75) return null;
    return k;
  };
  /** Tensão usada na balística da mira: a atual tensionando; antes disso, a cheia (a mira de quem vai atirar). */
  const rangedDraw = (k: Knight) => (k.combat.act === 'draw' && k.combat.phase === 'wind' ? k.combat.draw : 1);
  /** Onde o projétil (saindo com yaw/pitch) passa a 50..120 m, projetado na tela em px a partir do centro (até 4 marcas). */
  const dropLadder = (k: Knight, yaw: number, pitch: number, draw: number) => {
    const b = shotBallistics(k, draw, dropBl);
    if (b.gravity <= 0) return null;
    const m = bowMuzzle(k, yaw, bowM);
    const cx = window.innerWidth / 2, cy = window.innerHeight / 2;
    let n = 0;
    dropOut.length = 0;
    for (const d of DROP_D) {
      if (d <= b.zero) continue;
      dropP.set(m.x + Math.sin(yaw) * d, m.y + lobHeight(b.speed, b.gravity, pitch, d), m.z + Math.cos(yaw) * d).project(gfx.camera);
      if (dropP.z >= 1) continue;
      const t = dropTicks[n++];
      t.x = (dropP.x * 0.5 + 0.5) * window.innerWidth - cx; t.y = (-dropP.y * 0.5 + 0.5) * window.innerHeight - cy; t.d = d;
      if (t.y > window.innerHeight * 0.3) break;
      // legível: fora do anel da mira e com espaço para o número (perto do zero a queda é de poucos px: fica implícita)
      const last = dropOut.length ? dropOut[dropOut.length - 1].y : 0;
      if (t.y - last < 14) { n--; continue; }
      if (dropOut.length >= 4) break;
      dropOut.push(t);
    }
    return dropOut;
  };
  let menuYaw = 2.4, menuSnap = true, menuD = 3.3;
  const useOrbit = () => scene === 'bench' || scene === 'vale' || shot === 'sandbox' || shot === 'lineup' || shot === 'impact' || shot === 'gore' || shot === 'castelo' || shot === 'corre' || (shot === 'escalar' && params.get('cam') !== 'jogo') || (shot === 'cavalo' && !params.has('play')) || shot === 'escudo' || params.get('cam') === 'orbit' || (shot === 'br' && (params.get('view') === 'wall' || params.has('rack') || params.has('chao')));

  const loop = new FixedLoop(step, (alpha, dt, rawMs) => {
    netFrameSteps = 0;
    if (loading || !match) return;
    t += dt;
    // refazendo a partida (reconexão): a tela fica no último quadro, com o aviso e a porcentagem; todo o tempo vai para a sim
    // (e aqui também dá passos, mais quanto mais lento o quadro: com a página engasgada a fila de mensagens anda devagar)
    if (net?.catching && online()) { net.fastForward(match, Math.min(200, Math.max(10, rawMs * 0.6))); netLabel(); return; }
    const m = match, sim = m.sim, p = m.player;
    react();
    netLabel();
    // câmera lenta no instante em que a lâmina entra na execução
    if (cine.active && !climaxSlowDone && cine.t >= cine.dur * cine.climax - 0.06) { climaxSlowDone = true; slow(0.3, 0.42); }
    if (slowT > 0) { slowT -= dt; loop.timeScale = slowScale; } else { loop.timeScale = 1; slowScale = 1; }
    const fdt = fxFrozen ? 0 : dt * loop.timeScale * (replay ? 0.35 : 1);
    views.fx.update(fdt);
    views.gore.update(fdt, sim, gfx.camera.quaternion);
    screenFx(dt, scene === 'menu' ? null : p);
    views.kv.noTrails = !!replay;
    views.kv.sync(sim, alpha);
    views.arrows.sync(sim, alpha);
    views.fx.syncEmbers(sim, alpha, fdt, gfx.camera.position);
    views.horses.sync(sim, alpha, t);
    // replay: começa quando a câmera da execução (se houver) terminou; senão grava o que foi desenhado
    if (!replay && replayDue >= 0 && t >= replayDue && !cine.active && replayBuf.length > 10 && p) {
      const from = Math.max(replayBuf.first, replayDeath - 2.6);
      const k = replayKiller >= 0 ? sim.knights[replayKiller] : null;
      const yaw = k ? Math.atan2(k.pos.x - p.pos.x, k.pos.z - p.pos.z) + Math.PI / 2 : p.yaw + Math.PI / 2;
      replay = { rt: from, from, to: Math.min(replayBuf.last, replayDeath + 1.0), victim: p.id, killer: replayKiller, yaw };
      replayDue = -1;
      replayEl.classList.remove('hidden');
    } else if (!replay && replayDue >= 0 && t >= replayDue && !cine.active) replayDue = -1; // nada gravado: sem replay
    if (replay) {
      replay.rt += dt * 0.35;
      for (const k of sim.knights) if (replayBuf.sample(k.id, replay.rt, rpPose)) views.kv.pose(k.id, rpPose);
      if (replay.rt >= replay.to) endReplay();
    } else if (!fxFrozen && (scene === 'duel' || scene === 'br' || scene === 'team') && p && !p.dead) {
      const tv = m.simT - (1 - alpha) / 60;
      const near: number[] = [];
      for (const k of sim.knights) if (!k.dead && (k === p || k.distanceTo(p) < 25)) near.push(k.id);
      replayBuf.push(tv, near, (id, out) => views.kv.capture(id, out));
    } else if (p && p.dead && replayDue >= 0) {
      // ainda grava o corpo caindo até o replay começar
      const tv = m.simT - (1 - alpha) / 60;
      const ids = [p.id]; if (replayKiller >= 0) ids.push(replayKiller);
      replayBuf.push(tv, ids, (id, out) => views.kv.capture(id, out));
    }

    // clima: chuva, molhado, raios
    const sw = sim.weather;
    applyWeather();
    const L = lightning();
    env.weather.lightning = L * 0.85;
    gfx.fx.flash = L * 0.22 + glow * glow * 0.1;
    wetness.value = sw.rain * 0.9;
    views.gore.rain = sw.rain;
    if (audio) audio.rain = sw.rain;

    // câmera: no BR, morto, segue quem te matou (ou o líder) depois de um instante no seu corpo
    if ((scene === 'br' || scene === 'team') && p?.dead && brDeadAt < 0) { brDeadAt = t; m.lockTarget = -1; }
    const camK = (scene === 'br' || scene === 'team') && (!p || (p.dead && t - brDeadAt > 2.5)) && m.spectate >= 0 ? sim.knights[m.spectate] : p;
    const wasCine = cine.active;
    if (replay) {
      // de lado da linha entre os dois, girando devagar, em volta do meio deles
      const a = views.kv.bonePos(replay.victim, B.Chest), b = replay.killer >= 0 ? views.kv.bonePos(replay.killer, B.Chest) : null;
      if (a) mid.copy(a); if (a && b) mid.lerp(b, 0.5);
      const u = (replay.rt - replay.from) / Math.max(0.1, replay.to - replay.from);
      orbit.target.copy(mid); orbit.target.y = Math.max(mid.y, views.ground(mid.x, mid.z) + 0.9);
      orbit.yaw = replay.yaw + u * 0.7; orbit.pitch = 0.16 + u * 0.1; orbit.dist = 3.4 + u * 0.8;
      orbit.update();
      // perto de muro, casa ou encosta: a câmera não entra no cenário
      if (tp.keepClear(orbit.target, gfx.camera.position)) gfx.camera.lookAt(orbit.target);
    } else if (cine.active && (fxFrozen || cine.update(dt * loop.timeScale, sim, gfx.camera))) {
      // câmera da execução: idem
      if (!fxFrozen && tp.keepClear(cine.center, gfx.camera.position)) { gfx.camera.lookAt(cine.center); cine.focus = gfx.camera.position.distanceTo(cine.center); }
    }
    else if (scene === 'bench') {
      benchT += dt;
      if (sim.world.terrain) benchPath(benchT / (benchSeconds + 2));
      else {
        orbit.yaw = benchT * 0.35; orbit.dist = 8 + Math.sin(benchT * 0.4) * 5; orbit.pitch = 0.25 + Math.sin(benchT * 0.23) * 0.15;
        orbit.update();
      }
      if (benchT > 2 && !window.__juizo.bench) benchFrames.push(rawMs);
      if (benchT > 2 + benchSeconds && !window.__juizo.bench) {
        const f = [...benchFrames].sort((a, b) => a - b);
        window.__juizo.bench = {
          done: true, frames: f.length, backend: gfx.backend, preset: gfx.preset.name,
          avg: f.reduce((a, b) => a + b, 0) / f.length, p50: f[Math.floor(f.length * 0.5)], p95: f[Math.floor(f.length * 0.95)],
        };
      }
    } else if (scene === 'menu' && shot !== 'castelo') {
      if (menuWant) menuSwap();
      // menu: câmera de retrato no cavaleiro da classe escolhida, à direita da tela (o menu fica à esquerda),
      // de três quartos pelo lado de quem ele enfrenta; sem prévia, órbita lenta em volta do duelo
      const [a, b] = sim.knights;
      const pa = views.kv.bonePos(a.id, B.Pelvis), pb = views.kv.bonePos(b.id, B.Pelvis);
      const prev = menu.visible && menu.previewOn && shot !== 'castelo';
      if (prev && pa && pb) {
        const dx = pb.x - pa.x, dz = pb.z - pa.z;
        // quase de lado: o parceiro fica à esquerda, atrás do painel, e o cavaleiro da classe aparece inteiro
        const want = Math.atan2(dx, dz) + 1.3 + Math.sin(t * 0.11) * 0.18;
        // enquadra o cavaleiro inteiro entre o pé da ficha da classe e o pé da tela (janela baixa: afasta a câmera)
        const fr = previewFrame(menu.previewBottom(), gfx.camera.fov);
        camV.set(pa.x, a.pos.y + fr.lookY, pa.z);
        if (menuSnap) { menuYaw = want; mid.copy(camV); menuD = fr.dist; menuSnap = false; }
        menuYaw += wrapAngle(want - menuYaw) * (1 - Math.exp(-dt * 0.9));
        mid.lerp(camV, 1 - Math.exp(-dt * 4));
        menuD += (fr.dist - menuD) * (1 - Math.exp(-dt * 4));
        const d = menuD, side = Math.tan(THREE.MathUtils.degToRad(gfx.camera.fov) / 2) * gfx.camera.aspect * d * 0.7;
        const r = camV.set(Math.cos(menuYaw), 0, -Math.sin(menuYaw));
        orbit.yaw = menuYaw; orbit.pitch = 0.04; orbit.dist = d;
        env.fillBoost = 1.8;
        orbit.target.copy(mid).addScaledVector(r, -side);
      } else {
        env.fillBoost = 0;
        if (pa && pb) mid.lerp(camV.copy(pa).add(pb).multiplyScalar(0.5).setY(1.05), 1 - Math.exp(-dt * 1.5));
        menuYaw += dt * 0.045;
        const r = camV.set(Math.cos(menuYaw), 0, -Math.sin(menuYaw));
        orbit.yaw = menuYaw; orbit.pitch = 0.13; orbit.dist = 6.4;
        orbit.target.copy(mid).addScaledVector(r, menu.visible ? -1.5 : 0);
      }
      orbit.update();
    } else if (scene === 'vale' && !shot) {
      // câmera livre: arrasta para girar, roda aproxima, WASD anda (Shift voa rápido), segue o chão
      const sp = (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 45 : 12) * dt;
      const fx = -Math.sin(orbit.yaw), fz = -Math.cos(orbit.yaw);
      const mx = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0), mz = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
      orbit.target.x += (fx * mz - fz * mx) * sp; orbit.target.z += (fz * mz + fx * mx) * sp;
      const gy = views.ground(orbit.target.x, orbit.target.z) + 1.6;
      orbit.target.y += (gy - orbit.target.y) * Math.min(1, dt * 6);
      orbit.update();
      const cg = views.ground(gfx.camera.position.x, gfx.camera.position.z) + 0.6;
      if (gfx.camera.position.y < cg) { gfx.camera.position.y = cg; gfx.camera.lookAt(orbit.target); }
    } else if (useOrbit() || !camK) {
      orbit.update();
      if (shot && params.has('clear') && tp.keepClear(orbit.target, gfx.camera.position)) gfx.camera.lookAt(orbit.target);
    }
    else {
      if (input.zoom) { tp.zoomBy(input.zoom); input.zoom = 0; }
      const pel = views.kv.bonePos(camK.id, B.Pelvis);
      const downed = camK.state === 'down' || camK.state === 'dead' || camK.state === 'getup' || camK.state === 'crawl';
      // altura do corpo entre os dois últimos passos da sim, como a pelve (a cavalo ela sobe e desce com a passada: a
      // 40–50 fps a câmera tremia em degraus de 1 ou 2 passos por quadro)
      const py = camK.pos.y - (1 - alpha) * (camK.body.pos[B.Pelvis].y - camK.prevBody.pos[B.Pelvis].y);
      if (pel) focus.set(pel.x, downed ? pel.y + 0.5 : py + 1.45, pel.z);
      let lp: THREE.Vector3 | null = null;
      if (m.lockTarget >= 0) { const c = views.kv.bonePos(m.lockTarget, B.Chest); if (c) lp = lockPos.copy(c); }
      // destravou (Tab, o alvo morreu, arco na mão): a mira livre parte de onde a câmera está, sem salto
      if (wasLocked && !lp) input.pitch = (0.1 - tp.pitch) / 0.8;
      wasLocked = !!lp;
      if (turnLeft > 0) {
        // Tab sem inimigo: meia-volta rápida da câmera (e do corpo, que segue a mira); travou em alguém, para
        if (lp) turnLeft = 0;
        else {
          const d = Math.min(turnLeft, dt * Math.PI / 0.28);
          input.yaw += d; turnLeft -= d;
          input.pitch += (0 - input.pitch) * (1 - Math.exp(-dt * 10));
        }
      }
      if (input.lookReturn > 0 && !lp) {
        // soltou o Alt: a câmera volta para onde o corpo olha
        input.lookReturn -= dt;
        const kk = 1 - Math.exp(-dt * 16);
        input.yaw += wrapAngle(input.lookYaw - input.yaw) * kk;
        input.pitch += (input.lookPitch - input.pitch) * kk;
        if (input.lookReturn <= 0) { input.yaw = input.lookYaw; input.pitch = input.lookPitch; }
      }
      if (!lp && bowTrack >= 0 && camK === p) {
        // arco seguindo o alvo: o que o mouse mexeu desde o último quadro vira desvio (até ~20°); a câmera corre atrás
        // do peito do alvo mais esse desvio, então o centro da tela (a mira) fica onde o jogador escolheu em volta dele
        const c = views.kv.bonePos(bowTrack, B.Chest);
        if (c) { const r = bowTrackStep(bowSt, input.yaw, input.pitch, gfx.camera.position, c, dt); input.yaw = r.yaw; input.pitch = r.pitch; }
      }
      if (!lp) { tp.yaw = input.yaw; tp.pitch = 0.1 - input.pitch * 0.8; } // mouse para cima olha para cima (pitch da câmera > 0 olha para baixo)
      // câmera livre: inimigo perto (sem trava) afasta e centraliza a câmera para enquadrar a luta; correndo, centraliza e abre o FOV
      const fr = m.inputs[camK.id];
      const running = input.freeCam && camK === p && !!fr && !!(fr.buttons & BTN.SPRINT) && Math.hypot(fr.moveX, fr.moveZ) > 0.3 && camK.state === 'stand' && camK.stamina > 1;
      let near = false;
      if (input.freeCam && !lp && !downed) for (const o of sim.knights) if (o !== camK && !o.dead && !camK.isAlly(o) && o.state !== 'dead' && o.distanceTo(camK) < 6) { near = true; break; }
      tp.combat = near ? 1 : 0;
      tp.side = input.freeCam ? input.shoulderSide : 1;
      tp.sprint = running ? 1 : 0;
      tp.mounted = camK.mount >= 0 && !camK.dead ? 1 : 0;
      runFov += ((running ? 1 : 0) - runFov) * (1 - Math.exp(-dt * 4));
      tp.aimLift = lp ? input.lockAim : 0;
      tp.bow = camK.combat.act === 'draw' && camK.combat.phase === 'wind' ? 1 : 0;
      // revistando: o painel de saque aberto (ou o gesto de revistar) leva a câmera para o lado e para o recipiente
      const la = camK.combat.act === 'loot' ? camK.combat.lootAt : null;
      if (la) { tp.lootAt.set(la.x, la.y + 0.3, la.z); lootSeen = true; }
      if (!la && !invPanel.visible) lootSeen = false;
      tp.looting = (la || (invPanel.visible && lootSeen)) && camK === p ? 1 : 0;
      tp.update(focus, lp, dt, downed);
      // travado: a câmera enquadra o alvo e o mouse vertical sobe/desce a mira por cima disso
      if (lp) {
        const mc = views.kv.bonePos(camK.id, B.Chest);
        input.yaw = tp.yaw; input.pitch = lockedPitch(mc ? lp.y - mc.y : 0, Math.hypot(lp.x - camK.pos.x, lp.z - camK.pos.z), input.lockAim);
        // arco travado: mira reta no peito do alvo (o mouse vertical sobe e desce a mira para compensar a queda)
        if (camK.combat.ranged) {
          // a queda é compensada até o zero da arma (como na mira livre)
          bowAimAt(camK, lp.x, lp.y, lp.z, bowAng, rangedDraw(camK));
          input.pitch = bowAng.pitch + input.lockAim * 0.25;
        }
      }
    }
    if (wasCine && !cine.active) cineEndT = t;

    // câmera livre: o centro da tela é a mira (o golpe vira para o ponto e a altura sai da parte do corpo)
    const freeAimOn = input.freeCam && !input.freeLook && m.lockTarget < 0 && !!p && !p.dead && !cine.active && !useOrbit() && camK === p;
    xhair = null;
    xhDrop = null; xhShake = 0;
    leadWant = 0;
    // mirando o arremesso da lança, a mira é a mesma do arco
    const bowAim = !!p && (p.combat.ranged || p.combat.tossing);
    if (!freeAimOn || !bowAim) leadId = -1;
    input.aim = null;
    if (!freeAimOn) softId = -1;
    if (freeAimOn && bowAim) {
      // arco: a flecha sai na direção do ponto do centro da tela (a queda fica por conta de quem mira)
      aimDir.copy(tp.aimDir); // sem o giro do tremor
      const c = gfx.camera.position;
      // raio da câmera pelo centro da tela contra os ossos, cavalos e o mundo (o mesmo que a flecha acerta);
      // a flecha sai do arco em direção a esse ponto, a qualquer distância (perto a câmera sobre o ombro diverge muito)
      const ah = aimCast(sim, p!, c, aimDir, 140, aimHit);
      let dist = ah.t;
      // antecipação: onde o projétil encontra o alvo andando (a galope também: o projétil não herda o movimento de quem
      // atira); mirando na marca, a flecha converge na profundidade dela
      const lt = pickLead(p!, ah, c, aimDir);
      if (lt) {
        leadAim(p!, lt, rangedDraw(p!), leadA);
        const ch = lt.body.pos[B.Chest];
        const ox = leadA.x - ch.x, oy = leadA.y - ch.y, oz = leadA.z - ch.z;
        if (lt.id !== leadId) { leadOff.x = ox; leadOff.y = oy; leadOff.z = oz; leadId = lt.id; leadShow = 0; }
        else { const kk = 1 - Math.exp(-dt * 14); leadOff.x += (ox - leadOff.x) * kk; leadOff.y += (oy - leadOff.y) * kk; leadOff.z += (oz - leadOff.z) * kk; }
        leadP.x = ch.x + leadOff.x; leadP.y = ch.y + leadOff.y; leadP.z = ch.z + leadOff.z;
        dist = leadDepth(c.x, c.y, c.z, aimDir.x, aimDir.y, aimDir.z, leadP, ah.t);
        // só tensionando, e só quando antecipar faz diferença (mais de ~30 cm fora do peito)
        const drawing = p!.combat.act === 'draw' && p!.combat.phase === 'wind';
        if (menu.settings.lead !== 'off' && drawing && !leadA.far) leadWant = Math.min(1, Math.max(0, (leadA.off - 0.3) / 0.35));
      } else leadId = -1;
      // a queda é compensada até o zero da arma (a flecha passa no ponto da mira); mais longe, a régua mostra quanto cai
      bowAimAt(p!, c.x + aimDir.x * dist, c.y + aimDir.y * dist, c.z + aimDir.z * dist, bowAng, rangedDraw(p!));
      const { yaw, pitch } = bowAng;
      input.aim = { yaw, pitch, zone: null, face: yaw, bow: true };
      const on = ah.onTarget;
      // o rótulo mede de quem atira (não da câmera, que fica ~2,5 m atrás): entre os centros se mira um cavaleiro, senão até o ponto
      const hdist = ah.knight ? p!.distanceTo(ah.knight) : Math.hypot(c.x + aimDir.x * dist - p!.pos.x, c.z + aimDir.z * dist - p!.pos.z);
      const dr = p!.combat.act === 'draw' && p!.combat.phase === 'wind' ? p!.combat.draw : -1;
      // cajado: a brasa se desfaz no fim do alcance; mirando alguém mais longe, a mira avisa
      const far = p!.combat.staff && on && Math.hypot(c.x + aimDir.x * dist - p!.pos.x, c.z + aimDir.z * dist - p!.pos.z) > SPELL.ember.speed * SPELL.ember.life + 1;
      xhair = { label: rangedLabel(p!, dr, on ? (far ? `${Math.round(hdist)} m: longe demais` : `${Math.round(hdist)} m`) : ''), on: on && !far, reach: dr >= 0.95 && !far };
      if (dr >= 0) {
        xhShake = p!.combat.aimShake();
        if (dist > 30) xhDrop = dropLadder(p!, bowAng.yaw, bowAng.pitch, rangedDraw(p!));
      }
      softId = -1;
    } else if (freeAimOn) {
      const kind = strikeKind(p!.eq.weapon?.type, p!.combat.grip);
      aimBodies.length = 0; aimIds.length = 0;
      for (const o of sim.knights) {
        if (o === p || o.dead || p!.isAlly(o) || (o.state !== 'stand' && o.state !== 'roll') || o.distanceTo(p!) > 9) continue;
        const pe = o.body.pos[B.Pelvis], he = o.body.pos[B.Head];
        aimBodies.push({ x: pe.x, z: pe.z, pelvisY: pe.y, headY: he.y });
        aimIds.push(o.id);
      }
      aimDir.copy(tp.aimDir); // sem o giro do tremor
      const c = gfx.camera.position;
      let hit = aimBodies.length ? rayPick(c.x, c.y, c.z, aimDir.x, aimDir.y, aimDir.z, aimBodies) : null;
      // atrás de parede, prop ou morro não conta como na mira
      if (hit && tp.blocked(c, aimDir, Math.hypot(hit.x - c.x, hit.y - c.y, hit.z - c.z))) hit = null;
      // a câmera fica sobre o ombro: o corpo mira o ponto do centro da tela a ~8 m (convergência), não o eixo da câmera
      const ct = 8 / Math.max(0.3, Math.hypot(aimDir.x, aimDir.z));
      const face = Math.atan2(c.x + aimDir.x * ct - p!.pos.x, c.z + aimDir.z * ct - p!.pos.z);
      if (hit) {
        const z = zoneOf(hit.u);
        const hy = Math.atan2(hit.x - p!.pos.x, hit.z - p!.pos.z);
        input.aim = { yaw: hy, pitch: z.pitch, zone: z.zone, face: hy };
        // o ponto da mira fica na superfície do corpo, ~15 cm antes do centro (o alcance é medido centro a centro)
        const reach = Math.hypot(hit.x - p!.pos.x, hit.z - p!.pos.z) + 0.15 < strikeReach(p!.eq.weapon?.type);
        xhair = { label: aimLabel(z.zone, kind), on: true, reach };
        softId = -1;
      } else if ((si = softPick(p!.pos.x, p!.pos.z, input.yaw, aimBodies, aimIds.indexOf(softId))) >= 0) {
        // mira magnética: errou por pouco, o golpe vai para o inimigo mais alinhado; a altura ainda segue a câmera
        const b = aimBodies[si];
        const z = zoneOf(Math.max(-0.25, Math.min(1.2, heightOnBody(c.x, c.y, c.z, aimDir.x, aimDir.y, aimDir.z, b))));
        input.aim = { yaw: Math.atan2(b.x - p!.pos.x, b.z - p!.pos.z), pitch: z.pitch, zone: z.zone, face };
        const reach = Math.hypot(b.x - p!.pos.x, b.z - p!.pos.z) < strikeReach(p!.eq.weapon?.type);
        xhair = { label: aimLabel(z.zone, kind), on: true, reach };
        softId = aimIds[si];
      } else {
        softId = -1;
        input.aim = { yaw: face, pitch: input.pitch, zone: null, face };
        const pt = input.pitch;
        xhair = { label: idleAimLabel(pt, kind, aimBodies.length, scene === 'sandbox'), on: false, reach: false };
      }
    }

    // arco travado (Tab): a mesma mira, presa no peito do alvo, com a tensão
    let xhLock = false;
    if (!xhair && p && !p.dead && p.combat.ranged && m.lockTarget >= 0 && !cine.active && !useOrbit() && camK === p) {
      const dr = p.combat.act === 'draw' && p.combat.phase === 'wind' ? p.combat.draw : -1;
      xhair = { label: rangedLabel(p, dr, 'peito'), on: true, reach: dr >= 0.95 };
      xhLock = true;
    }

    // HUD
    tv = null;
    if (hud.visible) {
      const ch = m.cfg.champion ? championById(m.cfg.champion) : undefined;
      // online: o adversário humano não tem dificuldade (antes aparecia "Ana · Escudeiro")
      const humanFoe = !!m.cfg.seats && !!m.foe && m.seatKnights.includes(m.foe);
      const diff = m.cfg.mode !== 'duel' || humanFoe ? null : ch ? (ch.boss ? null : championDiff(ch).name) : DIFFICULTIES[m.cfg.difficulty].name;
      hud.update(dt, camK, scene === 'br' || scene === 'team' ? brFoe(camK) : m.foe, diff);
      hud.care(p, camK === p && !cine.active && !replay && !paused && !m.result && !hud.endVisible && !brhud.resultVisible && !invPanel.visible, !m.lesson || m.lesson.def.id === 'bandagem');
      // tecla recusada por falta de fôlego: aviso e a barra pisca (antes o clique sumia sem resposta)
      const pb = p && !p.dead ? m.inputs[p.id]?.buttons ?? 0 : 0;
      if (p && !p.dead && staminaRefused(pb & ~lastBtns, p.stamina, p.canAct() && p.combat.act === 'none', p.mount >= 0)) hud.tired(t);
      lastBtns = pb;
      let shown = false, lx = 0, ly = 0;
      const markId = m.lockTarget >= 0 ? m.lockTarget : bowTrack;
      if (markId >= 0 && !cine.active) {
        const c = views.kv.bonePos(markId, B.Chest);
        if (c) {
          proj.copy(c).project(gfx.camera);
          if (proj.z < 1) { lx = (proj.x * 0.5 + 0.5) * window.innerWidth; ly = (-proj.y * 0.5 + 0.5) * window.innerHeight; hud.lockAt(lx, ly); shown = true; }
        }
      }
      if (!shown) hud.lockAt(null);
      const hudOk = !!p && !p.dead && !cine.active && !hud.endVisible && !brhud.resultVisible;
      hud.aim(hudOk && !xhair && !p!.combat.ranged ? m.inputs[p!.id].pitch : null);
      hud.crosshair(hudOk ? xhair : null);
      hud.crosshairAt(xhLock && shown ? lx : null, ly);
      hud.crosshairDrop(hudOk && xhair && !xhLock ? xhDrop : null);
      hud.crosshairShake(hudOk && xhair ? xhShake : 0);
      // o próprio projétil a caminho passa por trás do centro da mira: ela fica translúcida para ele não sumir atrás dela
      // (e um instante depois de ele chegar ou se desfazer, para ver onde)
      if (p && ownFlying(p.id)) thruUntil = t + 0.6;
      hud.crosshairThru(hudOk && !!xhair && t < thruUntil);
      let sx: number | null = null, sy = 0;
      if (hudOk && softId >= 0) {
        const c = views.kv.bonePos(softId, B.Chest);
        if (c) { proj.copy(c).project(gfx.camera); if (proj.z < 1) { sx = (proj.x * 0.5 + 0.5) * window.innerWidth; sy = (-proj.y * 0.5 + 0.5) * window.innerHeight; } }
      }
      hud.softAt(sx, sy);
      // marca de antecipação: aparece e some devagar (não pisca com o alvo parando e andando)
      leadShow += ((hudOk && xhair && !xhLock ? leadWant : 0) - leadShow) * (1 - Math.exp(-dt * (leadWant > leadShow ? 7 : 12)));
      let lmx: number | null = null, lmy = 0;
      if (leadShow > 0.04 && leadId >= 0) {
        proj.set(leadP.x, leadP.y, leadP.z).project(gfx.camera);
        if (proj.z < 1) { lmx = (proj.x * 0.5 + 0.5) * window.innerWidth; lmy = (-proj.y * 0.5 + 0.5) * window.innerHeight; }
      }
      hud.leadAt(lmx, lmy, leadShow, lmx !== null && Math.hypot(lmx - window.innerWidth / 2, lmy - window.innerHeight / 2) < 7);
      hud.xhStamina(hudOk && xhair ? p!.stamina / 100 : null);
      tv = threatView(p);
      if (tv && net && online()) tv.eta = threatLead(tv.eta, net.delayMs);
      hud.threat(tv, menu.settings.warn);
      const dirOn = input.picking() && !!p && !p.dead && p.state === 'stand' && !cine.active && !hud.endVisible && !brhud.resultVisible;
      hud.stance(dirOn ? input.stance : null, tv, shown ? lx : undefined, shown ? ly : undefined);
      // seta do lado do corte (com a guarda direcional travada, as cunhas acima já mostram)
      const cutOn = hudOk && !dirOn && !paused && !replay && !m.result && menu.settings.warn !== 'off';
      hud.cutSide(cutOn ? cutMark(p!, m.inputs[p!.id]) : null, !xhair);
    }
    if (brhud.visible && sim.br) {
      brHintT -= dt;
      if (brHintT <= 0) { brHintT = 0.1; brHint = p && !p.dead && sim.interactChoice(p) !== 'horse' ? sim.br.hint(p) : null; }
      brhud.update(dt, sim, p, camK, tp.yaw, brHint);
      // painel de saque: aberto quando a sim diz; solta o mouse para arrastar e prende de volta ao fechar
      const invMe = p && !p.dead && !brhud.resultVisible && !replay ? p : null;
      invPanel.update(dt, sim, invMe);
    } else invPanel.show(false);
    input.invEnabled = scene === 'br' && !!p && !p.dead && !brhud.resultVisible && !replay;
    input.invOpen = invPanel.visible;
    if (invPanel.visible !== invWas) {
      invWas = invPanel.visible;
      input.releaseButtons();
      if (invWas) { if (document.pointerLockElement) document.exitPointerLock(); }
      else if (!paused && !shot && !brhud.resultVisible && p && !p.dead && document.pointerLockElement !== canvas) lockPointer(canvas);
    }
    // painel de teclas: o que o jogador pode fazer agora
    const khOn = hud.visible && !!p && !cine.active && !hud.endVisible && !brhud.resultVisible && !paused && !replay && input.enabled && !invPanel.visible;
    keyhints.update(dt, khOn ? { me: p, foe: hintFoe(p!, m.lockTarget >= 0 ? m.lockTarget : bowTrack), threat: tv, loot: brhud.visible && (!p || sim.interactChoice(p) !== 'horse') ? brHint : null, guardDir: input.guardDir, locked: m.lockTarget >= 0, bowTrack: bowTrack >= 0, freeCam: input.freeCam, horseNear: !!p && sim.interactChoice(p) === 'horse', ride: rideHint(sim, p), inv: scene === 'br', short: menu.settings.keys === 'auto' && !menu.trained, lesson: m.lesson?.def.id } : null);
    // olhando para um obstáculo baixo: o Espaço escala (a sim decide; aqui só a dica abaixo da mira)
    hud.climbPrompt(khOn && p!.climbHint ? (p!.climbHint === 2 ? 'Pular por cima' : 'Escalar') : null, !!p && p.stamina < CLIMB.minStamina);

    // fim da partida
    if (m.result && endAt < 0) {
      endAt = t;
      // torneio: conta na hora (sair antes da tela de fim não apaga a derrota)
      tEnd = null;
      if (scene === 'duel' && !shot) menu.duelDone();
      const cid = m.cfg.champion;
      if (scene === 'duel' && inTourney && cid && tourney && !tourney.over && cid === currentChampion(tourney)?.id) {
        const c = championById(cid)!, won = !!p && m.result.winner === p.id;
        tourney = afterBout(tourney, won);
        saveTourney();
        const next = currentChampion(tourney);
        tEnd = tourney.won ? ['Campeão', `${c.name} caiu. O torneio é seu.`, 'Menu', true]
          : won ? ['Vitória', '', `Próximo: ${next!.name}`, false]
          : tourney.over ? ['Fim do torneio', '', 'Recomeçar o torneio', false]
          : ['Morto', '', `Lutar de novo (${tourney.chances === 0 ? 'última chance' : `${tourney.chances} sobrando`})`, false];
      }
    }
    if (m.result && scene === 'duel' && !hud.endVisible && !cine.active && !replay && replayDue < 0 && t - endAt > 2.4 && (cineEndT < 0 || t - cineEndT > 1.2) && !shot) {
      hud.showEnd(m.result, p?.id ?? -1, m.stats, m.result.at);
      if (tEnd) hud.endTexts(...tEnd);
    }
    if (m.result && scene === 'menu' && t - endAt > 5 && !shot) { seed++; void load(menuCfg(seed)); return; }
    // BR: resultado alguns segundos depois de morrer (dá para continuar assistindo) e de novo no fim
    if (scene === 'br' && sim.br && p && !shot && !brhud.resultVisible && !cine.active) {
      if (sim.br.over && brOverAt < 0) brOverAt = t;
      const dead = p.dead && !brWatching && !replay && replayDue < 0 && t - brDeadAt > 5.5;
      const over = brOverAt >= 0 && !brFinal && t - brOverAt > 4;
      if (dead || over) {
        if (over) brFinal = true;
        brWatching = false;
        brhud.showResult(sim, p.id);
        input.enabled = false; input.clear();
        if (document.pointerLockElement) document.exitPointerLock();
      }
    }
    if (shot !== 'torneio') banner.update(dt);
    if (scene === 'team') teamHud.update(m, camK && camK !== p ? camK.id : -1, headOnScreen);
    // times: tela de fim depois que um lado acabou (e do replay, se você morreu por último)
    if (m.result && scene === 'team' && !hud.endVisible && !cine.active && !replay && replayDue < 0 && t - endAt > 2.6 && !shot) {
      const won = !!p && m.result.team === p.team;
      hud.showEnd(m.result, p?.id ?? -1, m.stats, m.result.at);
      const other = m.result.team === 0 ? TEAM_NAMES[1] : TEAM_NAMES[0];
      hud.endTexts(won ? 'Vitória' : (m.result.team ?? -1) < 0 ? 'Ninguém sai andando' : p ? 'Derrota' : 'Fim da batalha',
        (m.result.team ?? -1) < 0 ? '' : `Os ${other.toLowerCase()} caíram todos${won && p?.dead ? ' (você não viu o fim)' : ''}.`, 'Outra batalha', won);
      input.enabled = false; input.clear();
      if (document.pointerLockElement) document.exitPointerLock();
    }
    // treino guiado: painel; concluída, a próxima lição entra sozinha (a última volta ao menu)
    if (m.lesson) {
      const L = m.lesson, i = LESSONS.indexOf(L.def), last = i === LESSONS.length - 1;
      const wait = L.done ? L.t - L.doneAt : 0;
      lessonHud.update(L, L.done && !last ? 3.5 - wait : -1, p ? L.foe.distanceTo(p) : -1);
      if (L.done && scene === 'lesson' && !shot) menu.lessonDone(L.def.id);
      if (scene === 'lesson' && L.done && !lessonNext && !shot && wait > (last ? 6 : 3.5)) {
        lessonNext = true;
        if (last) void toMenu(); else void startLesson(LESSONS[i + 1].id);
        return;
      }
    }
    // liça a cavalo (treino): painel com o que fazer e a marca sobre o boneco (no outro lado da liça ele some na névoa)
    if (scene === 'sandbox' && m.cfg.mounted && p && !m.lesson && !params.has('nohud')) {
      const foe = m.foe, wt = p.eq.weapon ? WEAPONS[p.eq.weapon.type] : null, spear = wt?.head === 'spear';
      const swapped = saddleLoadout(m.cfg.loadout) !== m.cfg.loadout;
      lessonHud.guide({
        head: 'Liça a cavalo · treino livre',
        title: 'Golpe a galope',
        goal: 'Galope até o boneco (o losango dourado), passe ao lado dele e golpeie na passagem.',
        keys: `W anda · Shift galopa · o mouse vira e mira · botão esquerdo ${spear ? 'estoca' : 'golpeia'}: aperte uns 4 m antes de chegar · Tab trava no boneco · Espaço empina · E desmonta parado`,
        tip: `Arma: ${wt ? wt.name.toLowerCase() : 'nenhuma'}.${swapped ? ' A sua classe não luta a cavalo: aqui vai de Duelista.' : ''}`,
        done: tiltHits ? `Acertos: ${tiltHits} · a galope: ${tiltGallop}` : '',
      });
      const hs = foe && !foe.dead && !cine.active && !hud.endVisible && !paused ? headOnScreen(foe.id) : null;
      lessonHud.mark(hs && hs.dist > 6 && markVisible(hs.x, hs.y - 30, innerWidth, innerHeight) ? { x: hs.x, y: hs.y - 4, dist: foe!.distanceTo(p) } : null);
    }
    // treino: boneco (ou você) morto volta em alguns segundos
    if (scene === 'sandbox' && !shot && !demo) {
      if (sim.knights.some((k) => k.dead)) { if (restartAt < 0) restartAt = t + 4; }
      if (restartAt > 0 && t > restartAt) { seed++; void load(sandboxCfg(!!m.cfg.mounted)).then(() => hud.toast('Outro boneco')); return; }
    }

    env.update(t, gfx.camera.position, gfx.camera);
    rain.update(gfx.camera.position, sw.rain, 0.12 + L * 1.4, sw.wind, views.ground(gfx.camera.position.x, gfx.camera.position.z));
    views.update(gfx.camera, sw.rain, sw.wind, m, fdt, t);
    gfx.camera.getWorldDirection(camFwd);
    camUp.set(0, 1, 0).applyQuaternion(gfx.camera.quaternion);
    if (audio) audio.paused = loop.paused;
    audio?.update(dt, { position: gfx.camera.position, forward: camFwd, up: camUp }, sim, scene === 'menu' ? null : p);
    views.wv.syncProps(sim, alpha);
    // partida nova: um quadro com tudo à mostra compila os shaders agora, não na primeira luta, fogo ou cavalo
    if (warmPending) { warmPending = false; void warmUp(); return; }
    gfx.render();
    stats.push(dt * 1000);
    // ?fixo: sem ajuste automático (nem preset nem resolução), para medir um preset sem ele mudar no meio
    if (!fixedGfx) tuner.frame(dt * 1000, performance.now());
    stats.update(dt, () => ({
      preset: gfx.preset.label, backend: gfx.backend, escala: gfx.renderScale, 'sim ms': loop.simMs,
      // CPU do quadro (sim + preparar o desenho) contra o tempo do quadro: se a CPU usa pouco do quadro, quem segura é a placa
      'câmera lenta': loop.realtime < 0.97 ? `${Math.round(loop.realtime * 100)}% da velocidade real` : 'não', 'cpu ms': loop.cpuMs, gargalo: stats.stats().avg > 20 ? (loop.cpuMs < stats.stats().avg * 0.6 ? 'placa de vídeo' : 'processador') : 'nenhum',
      ...(p ? {
        estado: `${p.state} st ${p.stamina.toFixed(0)} eq ${p.balance.toFixed(0)} hp ${p.hp.toFixed(0)}`,
        golpe: `${p.combat.act}/${p.combat.phase} ${p.combat.grip}${p.combat.guard ? ' guarda' : ''}`,
      } : {}),
      ...gfx.info(), recursos: gfx.features.join(' '), ajuste: tuner.isTuning ? 'medindo' : 'ok',
    }));
    window.__juizo.frames++;
    // pronto só com a tela de carregamento já sumida (no esmaecer de 260 ms o print ainda pegava a tela por cima)
    if (window.__juizo.frames > 30 && ld.gone) window.__juizo.ready = true;
  });

  // ---------------- primeira partida ----------------
  if (scene === 'menu') {
    await load(menuCfg(seed));
    if (shot !== 'castelo') menu.show(true);
    if (params.get('panel')) menu.open(params.get('panel')!);
    else menu.open('');
  } else if (scene === 'duel') {
    const cfg = duelCfg(menu.settings, seed);
    lastDuel = cfg;
    hud.show(true);
    await load(cfg);
    input.enabled = !auto;
    // ?champion=<id>: luta avulsa contra um campeão do torneio (não conta no torneio salvo)
    const ch = cfg.champion ? championById(cfg.champion) : undefined;
    if (ch) banner.show(ch, CHAMPIONS.indexOf(ch), 3);
    if (params.has('pause')) hud.setPaused(true); // print da pausa (só a tela, o jogo segue)
  } else if (scene === 'bench') {
    const mp = params.get('map');
    await load({ mode: 'bench', seed, loadout: 'duelist', foe: 'duelist', difficulty: 'cavaleiro', ai: 'idle', map: mp === 'courtyard' || mp === 'valley' ? mp : undefined });
  } else if (scene === 'br') {
    await startBr(brCfg(menu.settings, seed));
    if (shot) { input.enabled = false; brhud.show(params.get('view') !== 'wall'); hud.show(params.get('view') !== 'wall'); }
  } else if (scene === 'team') {
    hud.show(true);
    await startTeam(teamCfg(menu.settings, seed));
    if (shot) input.enabled = false;
  } else if (scene === 'lesson') {
    hud.show(true);
    await load(lessonCfg(params.get('lesson') ?? LESSONS[0].id));
  } else if (scene === 'vale') {
    await load({ mode: 'explore', seed, loadout: params.get('loadout') ?? 'duelist', foe: 'duelist', difficulty: 'cavaleiro', ai: 'idle' });
    const C = match.sim.world.duelSpawns?.[0].pos ?? { x: 0, z: 0 };
    orbit.target.set(C.x, views.ground(C.x, C.z) + 1.6, C.z - 20); orbit.yaw = 0.6; orbit.pitch = 0.3; orbit.dist = 40; orbit.maxDist = 400;
  } else {
    await load(sandboxCfg());
    if (!shot && !demo) hud.show(true);
  }
  window.__juizo.loop = loop;
  (window.__juizo as any).input = input; // depuração e scripts de teste no navegador
  (window.__juizo as any).gfx = gfx; // idem (scripts/prof-draws.ts conta os draw calls por objeto)
  (window.__juizo as any).env = env; // idem (scripts/prof-custo.ts liga e desliga partes da cena)
  Object.defineProperty(window.__juizo, 'views', { get: () => views, configurable: true });
  window.__juizo.info = () => ({ backend: gfx.backend, preset: gfx.preset.name, scale: gfx.renderScale, features: gfx.features, ...gfx.info(), audio: audio?.ctx?.state ?? 'off', sons: audio?.cached });

  // ---------------- prints (cenas congeladas) ----------------
  const sim = match.sim, player = match.player;
  const gore = views.gore, fx = views.fx, camQ = gfx.camera.quaternion;
  const ins = sim.knights.map((k) => neutralInput(k.yaw));
  if (shot === 'sandbox') { orbit.yaw = 0.5; orbit.pitch = 0.32; orbit.dist = 11; }
  if (shot === 'lineup') { orbit.yaw = 0.2; orbit.pitch = 0.1; orbit.dist = 3.7; orbit.target.set(0, 1.05, 0); }
  if (shot === 'impact') { orbit.yaw = 1.25; orbit.pitch = 0.12; orbit.dist = 2.9; orbit.target.set(0, 1.25, 0); }
  if (shot === 'gore') { orbit.yaw = 0.9; orbit.pitch = 0.42; orbit.dist = 4.2; orbit.target.set(0.9, 0.35, 0.8); }
  if (shot === 'castelo') { orbit.yaw = Math.PI + 0.35; orbit.pitch = 0.16; orbit.dist = 9.5; orbit.target.set(0, 2.2, 1.5); }
  // ajustes de câmera por URL (inspeção): oy, op, od, ox, oh
  if (params.has('oy')) orbit.yaw = Number(params.get('oy'));
  if (params.has('op')) orbit.pitch = Number(params.get('op'));
  if (params.has('od')) orbit.dist = Number(params.get('od'));
  if (params.has('ox')) orbit.target.x = Number(params.get('ox'));
  if (params.has('oz')) orbit.target.z = Number(params.get('oz'));
  if (params.has('oh')) orbit.target.y = Number(params.get('oh')) + views.ground(orbit.target.x, orbit.target.z);
  if (shot && player && (shot === 'sandbox' || shot === 'lineup' || shot === 'gore')) for (let i = 0; i < 150; i++) sim.step(ins);
  if (shot === 'gore' && player) {
    // decapitado, sem braço, sem perna; o sangue corre alguns segundos e congela
    const [, a, b] = sim.knights;
    a.sever(B.UpperArmR, player.id, { x: -1, y: 0, z: 0 }, a.body.pos[B.UpperArmR], 18);
    b.sever(B.ThighL, player.id, { x: 0, y: 0, z: 1 }, b.body.pos[B.ThighL], 18);
    gore.onEvents(sim.events, gfx.camera.position, player.id, 0);
    sim.events = [];
    for (let i = 0; i < 60 * 3; i++) {
      if (i === 70) a.sever(B.Neck, player.id, { x: 0.6, y: 0.2, z: 0.8 }, a.body.pos[B.Neck], 18);
      ins[2].moveZ = 1;
      sim.step(ins);
      gore.onEvents(sim.events, gfx.camera.position, player.id, i / 60);
      gore.update(1 / 60, sim, camQ);
    }
    fxFrozen = true;
  }
  if (shot === 'exec' && player) {
    // execução congelada no instante do golpe (câmera cinematográfica)
    for (let i = 0; i < 30; i++) sim.step(ins);
    sim.knights[1].fall(4);
    for (let i = 0; i < 100; i++) {
      // de frente para quem caiu e ao alcance dele: o corpo rola para onde a queda o levar
      const c = sim.knights[1].body.pos[B.Chest], dx = c.x - player.pos.x, dz = c.z - player.pos.z;
      ins[0].yaw = Math.atan2(dx, dz); ins[0].moveZ = i < 90 && Math.hypot(dx, dz) > 1.1 ? 1 : 0;
      sim.step(ins);
    }
    const at = Number(params.get('at') ?? 0.62);
    let n = 0, total = 0;
    for (let i = 0; i < 200; i++) {
      ins[0].buttons = i < 2 ? BTN.INTERACT : 0;
      sim.step(ins);
      for (const e of sim.events) if (e.type === 'execution') { cine.start(sim, e.knight, e.victim, e.pos, e.duration, e.kind === 'decap' ? EXEC.decap.climax : EXEC.dagger.climax, gfx.camera.position, e.kind === 'decap'); total = e.duration; }
      gore.onEvents(sim.events, gfx.camera.position, player.id, i / 60);
      fx.onEvents(sim.events);
      gore.update(1 / 60, sim, camQ); fx.update(1 / 60);
      if (cine.active) cine.update(1 / 60, sim, gfx.camera);
      if (total > 0 && ++n >= Math.round(total * at * 60)) break;
    }
    fxFrozen = true;
  }
  if (shot === 'impact' && player) {
    // golpe roteirizado até a primeira faísca; congela o instante (sim e partículas)
    const aiMode = match.cfg.ai as DummyMode;
    for (let i = 0; i < 90; i++) sim.step(ins);
    const pitch = Number(params.get('hp') ?? 0.4);
    for (let i = 0; i < 200; i++) {
      ins[0].buttons = i < 3 ? BTN.ATTACK : 0; ins[0].pitch = pitch;
      dummyInput(aiMode, sim.knights[1], player, sim.tick, ins[1]);
      sim.step(ins);
      const ev = sim.events.filter((e) => e.type === 'clash' || (e.type === 'hit' && (e.spark || e.damage > 5)));
      if (ev.length) {
        fx.onEvents(ev);
        const after = Number(params.get('after') ?? 2);
        for (let j = 0; j < after; j++) { sim.step(ins); fx.update(1 / 60); }
        fx.update(0.02); fxFrozen = true; break;
      }
    }
  }
  /**
   * Prints de luta com piloto automático: a câmera do ombro olha para o adversário mais perto, como o jogador miraria
   * (o mouse não mexe no piloto; antes ela ficava no rumo do começo e o próprio corpo tapava o outro). O centro da
   * tela passa pelo outro: o rumo sai da posição da câmera (ombro 0,88 m, 3,5 m atrás, a câmera de luta).
   */
  const shotFaceFoe = () => {
    if (!player || params.get('cam') === 'orbit') return;
    let f: Knight | null = null, bd = 1e9;
    for (const k of match.sim.knights) if (k !== player && !k.dead && !player.isAlly(k)) { const d = k.distanceTo(player); if (d < bd) { bd = d; f = k; } }
    if (!f) { input.yaw = player.yaw; return; }
    let y = Math.atan2(f.pos.x - player.pos.x, f.pos.z - player.pos.z);
    for (let i = 0; i < 3; i++) {
      const cx = player.pos.x - Math.cos(y) * 0.88 - Math.sin(y) * 3.5, cz = player.pos.z + Math.sin(y) * 0.88 - Math.cos(y) * 3.5;
      y = Math.atan2(f.pos.x - cx, f.pos.z - cz);
    }
    input.yaw = y; input.pitch = 0;
  };
  if (shot === 'duelo' && player) {
    // duelo bot × bot visto do ombro do "jogador": para no primeiro golpe que entra depois de `min` s
    match.autopilot('campeao');
    const minT = Number(params.get('min') ?? 5), maxT = Number(params.get('at') ?? 40);
    for (let i = 0; i < maxT * 60; i++) {
      match.step(null);
      const ev = match.pending;
      // stop=draw: para com o arco do "jogador" tenso (arqueiro mirando)
      const stop = params.get('stop');
      const hit = match.simT > minT && (stop === 'draw' ? player.combat.act === 'draw' && player.combat.draw >= 0.92
        : stop === 'reload' ? player.combat.act === 'reload' && player.combat.t > player.combat.dur * 0.45
        : stop === 'wave' ? player.combat.act === 'wave' && player.combat.phase === 'recover' && player.combat.t > 0.1
        // stop=ember: a brasa do outro voando, a `ed` m do "jogador" (vê-se como ela chega)
        : stop === 'ember' ? sim.arrows.list.some((a) => a.ember && a.state === 'fly' && a.owner !== player.id && Math.hypot(a.pos.x - player.pos.x, a.pos.z - player.pos.z) < Number(params.get('ed') ?? 4))
        : ev.some((e) => e.type === 'hit' && e.attacker === player.id && e.damage > 6 && !e.deflected));
      gore.onEvents(ev, gfx.camera.position, player.id, match.simT);
      fx.onEvents(ev);
      gore.update(1 / 60, sim, camQ); fx.update(1 / 60);
      ev.length = 0;
      if (hit) { for (let j = 0; j < 2; j++) { match.step(null); fx.update(1 / 60); } match.pending.length = 0; break; }
    }
    fxFrozen = true;
    shotFaceFoe();
    if (params.get('cam') === 'orbit') {
      // de perto, em volta do "jogador" (oy relativo ao rumo dele)
      const c = player.body.pos[B.Chest];
      orbit.target.set(c.x, c.y, c.z); orbit.yaw = player.yaw + Number(params.get('oy') ?? 0); orbit.pitch = Number(params.get('op') ?? 0.1); orbit.dist = Number(params.get('od') ?? 2.4);
      orbit.update();
      // clear: como a câmera do replay/execução, sem entrar no cenário
      if (params.has('clear') && tp.keepClear(orbit.target, gfx.camera.position)) gfx.camera.lookAt(orbit.target);
    }
  }
  if (shot === 'times' && player) {
    // batalha em times: as linhas se encontram; para no primeiro golpe do "jogador" (ou em `at` s)
    match.autopilot('campeao');
    const maxT = Number(params.get('at') ?? 14);
    for (let i = 0; i < maxT * 60; i++) {
      match.step(null);
      const ev = match.pending;
      const hit = match.simT > 6 && ev.some((e) => e.type === 'hit' && e.attacker === player.id && e.damage > 4);
      gore.onEvents(ev, gfx.camera.position, player.id, match.simT);
      fx.onEvents(ev);
      gore.update(1 / 60, sim, camQ); fx.update(1 / 60);
      ev.length = 0;
      if (hit) break;
    }
    fxFrozen = true;
    shotFaceFoe();
  }
  if ((shot === 'aviso' || shot === 'aparo') && player) {
    // aviso do golpe (o anel fechando no meio da janela do parry) ou o instante de um aparo perfeito do "jogador"
    match.autopilot('carrasco');
    const maxT = Number(params.get('at') ?? 60);
    for (let i = 0; i < maxT * 60; i++) {
      match.step(null);
      const ev = match.pending;
      gore.onEvents(ev, gfx.camera.position, player.id, match.simT);
      fx.onEvents(ev);
      gore.update(1 / 60, sim, camQ); fx.update(1 / 60);
      const foe = match.foe!;
      const eta = foe.combat.impactEta();
      const done = shot === 'aviso'
        ? match.simT > 3 && player.combat.threatId === foe.id && eta > 0.05 && eta < 0.2
        : ev.some((e) => e.type === 'parry' && e.knight === player.id && e.perfect);
      ev.length = 0;
      if (done) { if (shot === 'aparo') for (let j = 0; j < 2; j++) { match.step(null); fx.onEvents(match.pending); fx.update(1 / 60); match.pending.length = 0; } break; }
    }
    fxFrozen = true;
    shotFaceFoe();
  }
  if ((shot === 'agarrao' || shot === 'derrubada') && player) {
    // agarrão: o "jogador" anda até o outro e agarra com C; congela segurando ou um instante depois da derrubada
    match.autopilot('carrasco');
    const gp = grabPilot(shot === 'derrubada' ? 'throw' : null);
    const maxT = Number(params.get('at') ?? 40);
    let after = -1;
    for (let i = 0; i < maxT * 60 && !match.result; i++) {
      match.step(null, gp.drive);
      const ev = match.pending;
      gore.onEvents(ev, gfx.camera.position, player.id, match.simT);
      fx.onEvents(ev);
      gore.update(1 / 60, sim, camQ); fx.update(1 / 60);
      if (after < 0 && ev.some((e) => e.type === 'grapple' && e.knight === player.id && e.move === 'throw' && e.ok)) after = Number(params.get('after') ?? 0.3) * 60;
      ev.length = 0;
      if (shot === 'agarrao' && gp.holding > Number(params.get('after') ?? 0.4)) break;
      if (after >= 0 && after-- <= 0) break;
    }
    fxFrozen = true;
    shotFaceFoe();
  }
  if (shot === 'treino' && player && match.lesson) {
    // treino guiado: o painel da lição e o golpe do boneco chegando (anel do aviso)
    const foe = match.lesson.foe;
    for (let i = 0; i < 12 * 60; i++) {
      match.step(null);
      match.pending.length = 0;
      const eta = foe.combat.impactEta();
      if (match.simT > 2 && eta > 0.06 && eta < 0.18) break;
    }
    fxFrozen = true;
  }
  if (shot === 'br') {
    // BR com você no piloto automático até `at` s; print do ombro (HUD) ou da muralha de fogo (view=wall)
    match.autopilot('campeao');
    const at = Number(params.get('at') ?? 170);
    for (let i = 0; i < at * 60; i++) {
      match.step(null);
      const ev = match.pending;
      if (i > (at - 6) * 60) { gore.onEvents(ev, gfx.camera.position, player?.id ?? -1, match.simT); brhud.onEvents(ev, sim, player?.id ?? -1); }
      ev.length = 0;
      if (match.sim.br?.over) break;
    }
    // você a `out` m para fora da muralha (negativo: dentro), sem passar do pé da serra: dali em diante ninguém chega andando
    const toFire = (k: NonNullable<typeof player>, out: number) => {
      const z = sim.br!.zone.cur, dx = k.pos.x - z.x, dz = k.pos.z - z.z, d = Math.hypot(dx, dz) || 1;
      let x = z.x + (dx / d) * (z.r + out), zz = z.z + (dz / d) * (z.r + out);
      const c = Math.min(1, 295 / Math.hypot(x, zz));
      x *= c; zz *= c;
      k.teleport(x, views.ground(x, zz) + 0.1, zz);
    };
    if (params.has('fogo') && player && !player.dead) {
      // fogo=N, para o print do aviso da zona
      toFire(player, Number(params.get('fogo')));
      for (let i = 0; i < 20; i++) { match.step(null); match.pending.length = 0; }
    }
    if (player) { input.yaw = player.yaw + Math.PI * 0.15; input.pitch = 0.1; }
    // result: a tela de resultado por cima (print do fim da partida)
    if (params.has('result') && player) {
      // result=dead: você cai no fogo um pouco antes (a tela de quem perdeu, com o placar e a muralha ainda andando)
      if (params.get('result') === 'dead' && !player.dead) {
        toFire(player, 60); player.hp = Math.min(player.hp, 6); // quase morto: o fogo resolve em segundos
        for (let i = 0; i < 60 * 90 && !player.dead; i++) { match.step(null); match.pending.length = 0; }
      }
      brhud.showResult(sim, player.id);
    }
    if (params.get('view') === 'wall') {
      const z = sim.br!.zone.cur, who = player && !player.dead ? player : sim.knights[match.leader()] ?? player!;
      const dx = who.pos.x - z.x, dz = who.pos.z - z.z, d = Math.hypot(dx, dz) || 1;
      const wx = z.x + (dx / d) * (z.r - 6), wz = z.z + (dz / d) * (z.r - 6);
      orbit.target.set(wx, views.ground(wx, wz) + 6, wz);
      orbit.yaw = Math.atan2(-dx / d, -dz / d) + Number(params.get('dy') ?? 0.5); orbit.pitch = 0.1; orbit.dist = 40;
    }
    if ((params.has('inv') || params.has('chao')) && player && !player.dead && sim.br) {
      // inv=N: painel de saque aberto no baú N (com itens variados, bolsa e chão); chao: os itens largados vistos de perto
      const br = sim.br, own = <T extends Item>(it: T): T => { it.uid = br.newUid(); return it; };
      const cs = br.containers.filter((c) => c.kind === 'chest'), c = cs[Number(params.get('inv') ?? 0) % cs.length];
      for (const k of sim.knights) if (k !== player && !k.dead && k.distanceTo(player) < 400) k.teleport(k.pos.x + 900, k.pos.y + 50, k.pos.z);
      player.teleport(c.reach.x, views.ground(c.reach.x, c.reach.z) + 0.1, c.reach.z);
      for (let i = 0; i < 30; i++) { match.step(null); match.pending.length = 0; }
      c.items = [own(makeArmor('cuirass')), own(makeWeapon('longsword', 'fine')), own(makeWeapon('axe', 'rusty')), own({ kind: 'arrows', uid: 0, n: 12 }),
        own({ kind: 'bandage', uid: 0 }), own(makeArmor('mailmitts')), own(makeWeapon('crossbow')), own({ kind: 'elixir', uid: 0 }), own(makeShield('buckler', 0))];
      c.version++;
      const fx0 = Math.sin(player.yaw), fz0 = Math.cos(player.yaw);
      const drop = (it: Item, f: number, r: number) => {
        const x = player.pos.x + fx0 * f + fz0 * r, z = player.pos.z + fz0 * f - fx0 * r;
        br.ground.push({ uid: it.uid, item: it, pos: { x, y: sim.phys.groundHeight(x, z, player.pos.y + 1.2, player.pos.y - 1), z }, yaw: f * 3 + r, born: sim.time });
      };
      drop(own(makeArmor('bascinet')), 0.9, 0.4); drop(own(makeArmor('greaves')), 1.2, -0.5); drop(own({ kind: 'bolts', uid: 0, n: 8 }), 0.7, -0.2);
      if (params.has('chao')) { drop(own(makeShield('heater', 0)), 1.3, 1.0); drop(own(makeShield('buckler', 1)), 0.4, -0.9); drop(own(makeArmor('gothic')), 1.6, 0.3); drop(own(makeArmor('gauntlets')), 0.6, 0.8); drop(own(makeArmor('vambraces')), 1.9, -0.9); drop(own({ kind: 'arrows', uid: 0, n: 10 }), 0.5, 0.25); drop(own({ kind: 'bandage', uid: 0 }), 1.0, 0.0); drop(own({ kind: 'elixir', uid: 0 }), 0.8, -0.55); }
      br.groundVersion++;
      player.eq.bag[0] = own(makeArmor('hauberk')); player.eq.bag[1] = own(makeWeapon('spear')); player.eq.armor.helmet = own(makeArmor('coif')); player.onArmorChanged();
      if (params.has('cheio')) {
        // cheio: tudo vestido e a bolsa lotada (os ícones de todas as vagas); as grevas quase quebradas
        const e = player.eq;
        e.armor.helmet = own(makeArmor('armet')); e.armor.chest = own(makeArmor('gothic')); e.armor.arms = own(makeArmor('vambraces'));
        e.armor.gauntlets = own(makeArmor('gauntlets')); e.armor.legs = own(makeArmor('greaves'));
        for (const r of Object.keys(e.armor.legs.integrity) as (keyof typeof e.armor.legs.integrity)[]) e.armor.legs.integrity[r]! *= 0.2;
        e.swords[0] = own(makeWeapon('montante', 'fine')); e.swords[1] = own(makeWeapon('mace', 'rusty'));
        e.bag[2] = own(makeWeapon('bow')); e.bag[3] = own(makeWeapon('staff')); e.bag[4] = own(makeArmor('kettle')); e.bag[5] = own(makeArmor('brigandine'));
        e.arrows = 14; e.bolts = 0;
        e.shield = own(makeShield('heater', 1));
        player.onArmorChanged(); player.onShieldChanged();
      }
      if (params.has('inv')) br.open(player, c.id);
      player.eq.elixirs = 2;
      if (params.has('beber')) {
        // beber=s: o jogador bebendo o elixir, s segundos depois de apertar H (o rosto e a mão de perto)
        player.stamina = 20;
        const n = Math.round(60 * Number(params.get('beber') || 0.65));
        for (let i = 0; i < n; i++) { const f = neutralInput(player.yaw); f.buttons = i < 2 ? BTN.DRINK : 0; match.step(f); match.pending.length = 0; }
        orbit.target.set(player.pos.x, player.pos.y + 1.45, player.pos.z);
        orbit.yaw = player.yaw + Number(params.get('oy') ?? 5.6); orbit.pitch = Number(params.get('op') ?? 0.05); orbit.dist = Number(params.get('od') ?? 1.7);
      } else if (params.has('chao')) {
        orbit.target.set(player.pos.x + fx0 * 1.1, player.pos.y + 0.2, player.pos.z + fz0 * 1.1);
        orbit.yaw = player.yaw + Number(params.get('oy') ?? 2.4); orbit.pitch = Number(params.get('op') ?? 0.55); orbit.dist = Number(params.get('od') ?? 3.2);
      }
    }
    if (params.has('rack')) {
      // armeiro n (ou baú com kind=chest) de perto, de frente
      const kind = params.get('kind') ?? 'rack';
      const cs = sim.br!.containers.filter((c) => c.kind === kind), c = cs[Number(params.get('rack')) % Math.max(1, cs.length)];
      if (c) {
        orbit.target.set(c.pos.x, views.ground(c.pos.x, c.pos.z) + 0.8, c.pos.z);
        orbit.yaw = c.yaw + Number(params.get('oy') ?? 0.3); orbit.pitch = Number(params.get('op') ?? 0.12); orbit.dist = Number(params.get('od') ?? 2.8);
      }
    }
  }
  if (shot === 'cavalo' && player && player.mount >= 0) {
    // cavalo do jogador visto de lado: look=N escolhe a pelagem, gait=0..3 (parado, passo, trote, galope)
    const h = sim.horses[player.mount];
    if (params.has('look')) (h as { look: number }).look = Number(params.get('look'));
    const gait = Number(params.get('gait') ?? 0);
    const inp = ins[player.id];
    // atk=s: golpe solto s segundos antes do quadro (pitch=p escolhe a altura)
    const n = 60 * Number(params.get('at') ?? 3), atk = params.has('atk') ? n - Math.round(60 * Number(params.get('atk'))) : -9;
    for (let i = 0; i < n; i++) {
      inp.yaw = h.yaw; inp.moveZ = gait > 0 ? 1 : 0; inp.pitch = Number(params.get('pitch') ?? 0);
      inp.buttons = (gait >= 3 ? BTN.SPRINT | BTN.JOG : gait === 2 ? BTN.JOG : 0) | (i >= atk && i < atk + 3 ? BTN.ATTACK : 0);
      sim.step(ins);
    }
    if (params.has('play')) hud.show(true);
    // fw=m: alvo m metros à frente do cavalo (close na cabeça)
    const fw = Number(params.get('fw') ?? 0);
    orbit.target.set(h.pos.x + Math.sin(h.yaw) * fw, h.pos.y + 1.05 + Number(params.get('oh') ?? 0), h.pos.z + Math.cos(h.yaw) * fw);
    orbit.yaw = h.yaw + Math.PI / 2 + Number(params.get('dy') ?? 0); orbit.pitch = 0.1; orbit.dist = 5.6;
    if (params.has('oy')) orbit.yaw = Number(params.get('oy'));
    if (params.has('op')) orbit.pitch = Number(params.get('op'));
    if (params.has('od')) orbit.dist = Number(params.get('od'));
  }
  if (shot === 'alcance' && player && sim.knights[1]) {
    // tiro à distância visto do ombro de quem atira: o alvo (parado) a `dist` m; tensiona mirando no peito (+`lift` m).
    // Sem `fly`: congela tensionado (mira e régua de queda). Com `fly=m`: solta e congela com o projétil a m metros;
    // `puff`: congela logo depois de a brasa se desfazer no fim do alcance
    const foe = sim.knights[1], dist = Number(params.get('dist') ?? 45), lift = Number(params.get('lift') ?? 0);
    // walk=1: o alvo anda de lado (1,75 m/s); walk=2: corre (~4 m/s); começa deslocado para estar no meio ao congelar
    const walk = Number(params.get('walk') ?? 0);
    foe.teleport(player.pos.x + (walk === 2 ? 5.4 : walk === 1 ? 2.2 : 0), player.pos.y, player.pos.z + dist);
    const fin = ins[foe.id];
    const inp = ins[player.id];
    input.yaw = Math.atan2(1.3, dist); input.pitch = Number(params.get('pitch') ?? 0.115);
    const fly = params.has('fly') ? Number(params.get('fly')) : -1, puff = params.has('puff');
    let shotAt = -1, burstAt: { x: number; y: number; z: number } | null = null;
    for (let i = 0; i < 600; i++) {
      const ch = foe.body.pos[B.Chest];
      bowAimAt(player, ch.x, ch.y + lift, ch.z, bowAng, rangedDraw(player));
      inp.yaw = bowAng.yaw; inp.pitch = bowAng.pitch;
      const full = player.combat.act === 'draw' && player.combat.draw >= 1 && player.combat.drawHold > 0.2;
      inp.buttons = (fly < 0 && !puff) || (shotAt < 0 && !full) ? BTN.ATTACK : 0;
      if (walk === 1) { fin.yaw = Math.PI; fin.moveX = -1; fin.moveZ = 0; }
      else if (walk === 2) { fin.yaw = -Math.PI / 2; fin.moveX = 0; fin.moveZ = 1; fin.buttons = BTN.SPRINT; }
      sim.step(ins);
      gore.onEvents(sim.events, gfx.camera.position, player.id, i / 60);
      fx.onEvents(sim.events); fx.update(1 / 60);
      if (sim.events.some((e) => e.type === 'arrowShot')) shotAt = i;
      const be = sim.events.find((e) => e.type === 'emberBurst' || e.type === 'arrowStick');
      const burst = !!be;
      if (be && 'pos' in be) burstAt = be.pos;
      sim.events = [];
      const a = sim.arrows.list.find((x) => x.owner === player.id && x.state === 'fly');
      if (fly < 0 && !puff && full && player.combat.drawHold > 0.5) break;
      if (fly >= 0 && a && Math.hypot(a.pos.x - player.pos.x, a.pos.z - player.pos.z) >= fly) break;
      if (puff && shotAt >= 0 && burst) { for (let j = 0; j < 6; j++) { sim.step(ins); fx.update(1 / 60); fx.syncEmbers(sim, 1, 1 / 60); } sim.events = []; break; }
    }
    // andando: a câmera (e a mira) no peito de onde o alvo parou, como quem acompanha
    if (walk) { const fc = foe.body.pos[B.Chest]; input.yaw = Math.atan2(fc.x - player.pos.x + 1.3, fc.z - player.pos.z); }
    // cam=orbit: de lado, no projétil (ou no sopro / em quem atira)
    const a = sim.arrows.list.find((x) => x.owner === player.id && x.state === 'fly');
    const c = a ? a.pos : burstAt ?? player.body.pos[B.Chest];
    orbit.target.set(c.x, c.y, c.z);
    orbit.yaw = Number(params.get('oy') ?? Math.PI / 2); orbit.pitch = Number(params.get('op') ?? 0.08); orbit.dist = Number(params.get('od') ?? 6);
    orbit.update();
    hud.show(true);
    fxFrozen = true;
  }
  if (shot === 'corre' && player) {
    // cavaleiro da classe correndo (gait 0..3 como no cavalo) para o lado `dir` (rad, relativo ao rumo inicial);
    // atk=s golpe solto s segundos antes do quadro; draw segura o clique (arco, besta, cajado); câmera em volta (oy relativo)
    const gait = Number(params.get('gait') ?? 3), yaw = player.yaw + Number(params.get('dir') ?? 1.57);
    const inp = ins[player.id];
    const n = 60 * Number(params.get('at') ?? 1.6), atk = params.has('atk') ? n - Math.round(60 * Number(params.get('atk'))) : -9;
    // t=s: T apertado s segundos antes do quadro, segurado por th s (arremesso da lança, golpe de escudo)
    const tAt = params.has('t') ? n - Math.round(60 * Number(params.get('t'))) : Infinity, tEnd = tAt + Math.max(2, Math.round(60 * Number(params.get('th') ?? 0)));
    for (let i = 0; i < n; i++) {
      inp.yaw = yaw; inp.moveZ = gait > 0 ? 1 : 0; inp.pitch = Number(params.get('pitch') ?? 0);
      inp.buttons = (gait >= 3 ? BTN.SPRINT | BTN.JOG : gait === 2 ? BTN.JOG : 0) | (i >= atk && i < atk + 3 ? BTN.ATTACK : 0)
        | (params.has('draw') && i > 20 ? BTN.ATTACK : 0) | (params.has('block') ? BTN.GUARD : 0)
        | (i >= tAt && i < tEnd ? BTN.SPECIAL : 0);
      sim.step(ins);
      gore.onEvents(sim.events, gfx.camera.position, player.id, i / 60);
      fx.onEvents(sim.events); fx.update(1 / 60);
      sim.events = [];
    }
    const c = player.body.pos[B.Pelvis];
    orbit.target.set(c.x, c.y + Number(params.get('oh') ?? 0.15), c.z);
    orbit.yaw = player.yaw + Number(params.get('oy') ?? Math.PI / 2); orbit.pitch = Number(params.get('op') ?? 0.08); orbit.dist = Number(params.get('od') ?? 3.4);
    orbit.update();
    fxFrozen = true;
  }
  if (shot === 'escalar' && player) {
    // escalada: o jogador de frente para o obstáculo (alvo = tag da caixa: cart, crate, fence...; n = qual delas) a
    // `d` m da face; Espaço e o quadro `at` s depois (sem at: a dica antes de apertar). Câmera em volta (oy relativo)
    const tag = params.get('alvo') ?? 'cart', nth = Number(params.get('n') ?? 0);
    const st = sim.world.statics.filter((b) => b.tag === tag && !b.noCollide)[nth] ?? sim.world.statics[1];
    const by = 2 * Math.atan2(st.rot.y, st.rot.w), side = Number(params.get('lado') ?? 1);
    const fx = Math.sin(by) * side, fz = Math.cos(by) * side, d = st.half.z + 0.3 + Number(params.get('d') ?? 0.6);
    const px = st.pos.x + fx * d, pz = st.pos.z + fz * d;
    player.teleport(px, sim.phys.groundHeight(px, pz, st.pos.y + st.half.y + 2, 0) + 0.02, pz);
    player.yaw = Math.atan2(-fx, -fz);
    const inp = ins[player.id];
    inp.yaw = player.yaw;
    for (let i = 0; i < 40; i++) sim.step(ins);
    if (params.has('at')) {
      const n = Math.round(60 * Number(params.get('at')));
      for (let i = 0; i < n + 2; i++) { inp.buttons = i === 1 ? BTN.ROLL : 0; sim.step(ins); }
      inp.buttons = 0;
    }
    sim.events = [];
    const c = player.body.pos[B.Pelvis];
    orbit.target.set(c.x, c.y + Number(params.get('oh') ?? 0.1), c.z);
    orbit.yaw = player.yaw + Number(params.get('oy') ?? 1.2); orbit.pitch = Number(params.get('op') ?? 0.12); orbit.dist = Number(params.get('od') ?? 4);
    orbit.update();
    hud.show(true);
  }
  if ((shot === 'escudo') && player) {
    // escudo no braço: o "jogador" parado (guard: na guarda alta), visto de perto em volta dele; o adversário à frente.
    player.forceShieldUp = params.has('guard');
    if (!params.has('play')) hud.show(false);
    // sh=heater|buckler: dá o escudo (com arma de duas mãos ele vai nas costas)
    if (params.has('sh')) { player.eq.shield = makeShield(params.get('sh') === 'buckler' ? 'buckler' : 'heater', Number(params.get('slook') ?? 0)); player.onShieldChanged(); }
    if (params.has('slook') && player.eq.shield) player.eq.shield.look = Number(params.get('slook'));
    const foe = sim.knights[1];
    if (foe && params.has('foeguard')) foe.forceShieldUp = true;
    for (let i = 0; i < 150; i++) { ins[0].buttons = params.has('guard') ? BTN.GUARD : 0; sim.step(ins); }
    const c = player.body.pos[B.Chest];
    orbit.target.set(c.x, c.y + Number(params.get('oh') ?? -0.15), c.z);
    orbit.yaw = player.yaw + Number(params.get('oy') ?? 0.8); orbit.pitch = Number(params.get('op') ?? 0.1); orbit.dist = Number(params.get('od') ?? 2.3);
    orbit.update();
  }
  if (shot === 'castelo' || shot === 'menu') {
    for (let i = 0; i < 60 * Number(params.get('at') ?? 4); i++) match.step(null);
    match.pending.length = 0;
  }
  if (shot) loop.paused = !!params.has('freeze') || shot === 'br' || shot === 'impact' || shot === 'gore' || shot === 'exec' || shot === 'duelo' || shot === 'aviso' || shot === 'aparo' || shot === 'agarrao' || shot === 'derrubada' || shot === 'treino' || shot === 'torneio' || shot === 'times' || shot === 'cavalo' || shot === 'corre' || shot === 'alcance' || shot === 'escalar' || shot === 'escudo';
  loop.start();
}

boot().catch((e) => {
  console.error(e);
  window.__juizo.errors.push(String(e?.stack ?? e));
  document.getElementById('boot')?.classList.add('hidden'); // a tela de carregamento taparia o erro
  document.body.insertAdjacentHTML('beforeend', `<pre style="color:#f88;padding:20px">${String(e?.stack ?? e)}</pre>`);
});

/** Rótulo da mira de tiro: tensão do arco; besta erguida, recarregando ou descarregada; munição acabando. */
function rangedLabel(p: Knight, dr: number, where: string): string {
  const c = p.combat, sep = (a: string) => (a && where ? `${a} · ${where}` : a || where);
  if (c.tossing) return sep('solte T: arremessar');
  if (c.xbow) {
    if (c.act === 'reload') return sep(`recarregando ${Math.round(Math.min(1, c.t / Math.max(1e-3, c.dur)) * 100)}%${c.gallopNow() ? ' (parado: a galope)' : ''}`);
    if (dr >= 0) return sep(dr >= 1 ? 'pronta: solte para disparar' : 'erguendo');
    if (c.loaded) return where;
    return p.eq.bolts > 0 ? sep('descarregada: clique para recarregar') : 'sem virotes';
  }
  if (c.staff) {
    if (c.act === 'wave') return 'repulsão';
    if (dr >= 0) return sep(dr >= 1 ? 'brasa pronta: solte' : 'concentrando');
    return p.eq.essence >= SPELL.ember.cost ? where : sep('sem essência: bordão');
  }
  if (dr >= 0) return sep(`tensão ${Math.round(dr * 100)}%`);
  return p.eq.arrows > 0 ? where : 'sem flechas';
}
