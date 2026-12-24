// Motor de áudio (Web Audio): sons posicionais com HRTF, reverb por área (resposta ao impulso gerada), vozes por
// cavaleiro (ator + altura base, sorteio sem repetir, elmo fechado abafa), limite de vozes com prioridade, zumbido
// no ouvido depois de golpe no elmo e ambiente (vento, fogo, chuva, trovão, corvos, sino). Só reage aos SimEvents.
import type { SimEvent } from '../sim/events.ts';
import type { Sim } from '../sim/sim.ts';
import type { Knight } from '../sim/knight/knight.ts';
import { B } from '../sim/skeleton.ts';
import { BOLT } from '../sim/data.ts';
import type { WorldDef } from '../sim/world/types.ts';
import { synthSfx, SFX_KINDS, SFX_SR, LOOPS, type SfxKind } from './sfx.ts';
import { ACTORS, synthVoice, type VoiceCat } from './voice.ts';

type P3 = { x: number; y: number; z: number };
type Acoustic = WorldDef['acoustic'];

const VOICE_PRIO: Record<VoiceCat, number> = { death: 6, agony: 6, burn: 6, choke: 5, painHeavy: 4, painLight: 3, effort: 2, moan: 2, breath: 1 };
const VOICE_VARIANTS = 5;
const SFX_VARIANTS = 5;
/** Pastas do freesound (docs/ASSETS.md) para as chaves do motor. */
const SAMPLE_CATS: Record<string, string> = {
  esforco: 'v:effort', 'dor-leve': 'v:painLight', 'dor-forte': 'v:painHeavy', agonia: 'v:agony', engasgo: 'v:choke', morte: 'v:death',
  ofegante: 'v:breath', gemido: 'v:moan', 'aco-aco': 'clash', 'aco-placa': 'scrape', amassado: 'dent', 'corte-carne': 'flesh', osso: 'bone',
  aparo: 'parry', 'aparo-perfeito': 'parryPerfect', 'estocada-malha': 'mail', 'passo-armadura': 'stepStone', fogo: 'fire', chuva: 'rain', trovao: 'thunder', corvo: 'crow', sino: 'bell',
};

interface Playing { src: AudioBufferSourceNode; gain: GainNode; pan: PannerNode; knight: number; prio: number; end: number; follow: boolean }

export class AudioEngine {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private lowpass!: BiquadFilterNode;
  private dry!: GainNode;
  private reverb!: ConvolverNode;
  private wetIn!: GainNode;
  private ambBus!: GainNode;
  private tin: { o1: OscillatorNode; o2: OscillatorNode; g: GainNode } | null = null;
  private cache = new Map<string, AudioBuffer>();
  private samples = new Map<string, AudioBuffer[]>();
  private bags = new Map<string, number[]>();
  private voices: Playing[] = [];
  private sfxCount = 0;
  /** onde está o ouvinte (câmera) no último quadro */
  private readonly listenerPos = { x: 0, y: 0, z: 0 };
  private loops = new Map<string, { src: AudioBufferSourceNode; g: GainNode; pan?: PannerNode }>();
  /** sons em laço que duram uma ação de um cavaleiro (manivela da besta, bandagem, elixir): param quando a ação acaba */
  private acts: { knight: number; act: string; src: AudioBufferSourceNode; g: GainNode; pan: PannerNode; gain: number }[] = [];
  private ambT = { crow: 12, bell: 40 };
  private areaT = 0;
  private acoustic: Acoustic;
  private world: WorldDef;
  maxVoices: number;
  maxSfx: number;
  /** chuva (0..1) para o laço de chuva */
  rain = 0;
  /** jogo pausado: a sim parou, então manivela, bandagem e zumbido (que só acabam com a ação) ficam mudos */
  paused = false;
  volume = 0.8;

  constructor(world: WorldDef, quality: 'low' | 'high') {
    this.world = world;
    this.acoustic = world.acoustic;
    this.maxVoices = quality === 'low' ? 6 : 10;
    this.maxSfx = quality === 'low' ? 20 : 36;
    this.hrtfRange = quality === 'low' ? 8 : Infinity;
  }
  /** Até onde o som posicional usa HRTF (convolução por som no thread de áudio); além disso, pan simples. No Baixo
   *  e no Mínimo só os sons perto (golpes no seu escudo, sua respiração): pesava num PC fraco com muitos sons. */
  private hrtfRange: number;

  /** Cria o contexto (no primeiro gesto do jogador; o navegador bloqueia antes). */
  start() {
    if (this.ctx) { if (this.ctx.state === 'suspended') void this.ctx.resume(); return; }
    const AC = (window as any).AudioContext ?? (window as any).webkitAudioContext;
    if (!AC) return;
    const ctx: AudioContext = new AC({ latencyHint: 'interactive' });
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.2;
    this.master = ctx.createGain(); this.master.gain.value = this.volume;
    this.lowpass = ctx.createBiquadFilter(); this.lowpass.type = 'lowpass'; this.lowpass.frequency.value = 20000; this.lowpass.Q.value = 0.5;
    this.dry = ctx.createGain();
    this.wetIn = ctx.createGain(); this.wetIn.gain.value = 1;
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this.impulse(this.acoustic);
    this.ambBus = ctx.createGain(); this.ambBus.gain.value = 0.55;
    this.dry.connect(this.lowpass);
    this.wetIn.connect(this.reverb); this.reverb.connect(this.lowpass);
    this.ambBus.connect(this.lowpass);
    this.lowpass.connect(this.master); this.master.connect(comp); comp.connect(ctx.destination);
    void this.loadSamples();
    this.startAmbience();
    this.prewarm();
  }

  /** Novo mapa (nova partida): fogo nas luzes do mapa, reverb da área, vozes caladas. */
  setWorld(world: WorldDef) {
    this.world = world;
    for (const v of this.voices) { try { v.src.stop(); } catch { /* já parou */ } }
    this.voices.length = 0;
    for (const a of [...this.acts]) this.stopAct(a);
    if (!this.ctx) { this.acoustic = world.acoustic; return; }
    for (const [key, l] of this.loops) {
      if (!key.startsWith('fire')) continue;
      try { l.src.stop(); } catch { /* já parou */ }
      l.g.disconnect(); l.pan?.disconnect();
      this.loops.delete(key);
    }
    this.world.lights.filter((l) => l.kind !== 'window').slice(0, 8).forEach((l, i) => this.loop(`fire${i}`, 'fire', l.kind === 'torch' ? 0.25 : 0.6, l.pos));
    this.setAcoustic(world.acoustic);
  }

  /** Volume geral 0..1. */
  setVolume(v: number) {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  setAcoustic(a: Acoustic) {
    if (a === this.acoustic || !this.ctx) { this.acoustic = a; return; }
    this.acoustic = a;
    this.reverb.buffer = this.impulse(a);
  }

  // ---------------- buffers ----------------
  private toBuffer(x: Float32Array, sr: number): AudioBuffer {
    const b = this.ctx!.createBuffer(1, x.length, sr);
    b.copyToChannel(x as Float32Array<ArrayBuffer>, 0);
    return b;
  }

  /** Sorteio sem repetir (saco embaralhado). */
  private draw(key: string, n: number): number {
    let bag = this.bags.get(key);
    if (!bag || !bag.length) {
      const last = bag && (bag as any).last;
      bag = Array.from({ length: n }, (_, i) => i).sort(() => Math.random() - 0.5);
      if (bag.length > 1 && bag[bag.length - 1] === last) bag.unshift(bag.pop()!);
      this.bags.set(key, bag);
    }
    const v = bag.pop()!;
    (bag as any).last = v;
    return v;
  }

  private sfxBuffer(kind: SfxKind): AudioBuffer {
    const smp = this.samples.get(kind);
    if (smp?.length) return smp[this.draw('s:' + kind, smp.length)];
    const v = this.draw(kind, SFX_VARIANTS);
    const key = `${kind}:${v}`;
    let b = this.cache.get(key);
    if (!b) { b = this.toBuffer(synthSfx(kind, v + 1), SFX_SR); this.cache.set(key, b); }
    return b;
  }

  private voiceBuffer(actor: number, cat: VoiceCat): AudioBuffer {
    const smp = this.samples.get('v:' + cat);
    if (smp?.length) return smp[this.draw(`sv:${actor}:${cat}`, smp.length)];
    const v = this.draw(`v:${actor}:${cat}`, VOICE_VARIANTS);
    const key = `v:${actor}:${cat}:${v}`;
    let b = this.cache.get(key);
    if (!b) { b = this.toBuffer(synthVoice(cat, ACTORS[actor], v + 1 + actor * 31), 24000); this.cache.set(key, b); }
    return b;
  }

  /** Gera em segundo plano os sons mais comuns (fatias pequenas, sem travar o quadro). */
  private prewarm() {
    const jobs: (() => void)[] = [];
    for (const k of ['clash', 'parry', 'parryPerfect', 'scrape', 'dent', 'flesh', 'whoosh', 'stepStone', 'stepMud', 'fall', 'kick'] as SfxKind[]) for (let v = 0; v < SFX_VARIANTS; v++) jobs.push(() => this.cache.has(`${k}:${v}`) || this.cache.set(`${k}:${v}`, this.toBuffer(synthSfx(k, v + 1), SFX_SR)));
    // vozes: primeiro duas tomadas das mais comuns, depois o resto delas e as de morte (o sorteio passa pelas 5 tomadas;
    // uma tomada nova gerada na hora custava alguns ms no meio da luta)
    const voice = (a: number, c: VoiceCat, v: number) => jobs.push(() => {
      const key = `v:${a}:${c}:${v}`;
      if (!this.cache.has(key)) this.cache.set(key, this.toBuffer(synthVoice(c, ACTORS[a], v + 1 + a * 31), 24000));
    });
    for (let a = 0; a < ACTORS.length; a++) for (const c of ['effort', 'painLight', 'painHeavy'] as VoiceCat[]) for (let v = 0; v < 2; v++) voice(a, c, v);
    for (let a = 0; a < ACTORS.length; a++) for (const c of ['effort', 'painLight', 'painHeavy'] as VoiceCat[]) for (let v = 2; v < VOICE_VARIANTS; v++) voice(a, c, v);
    for (let a = 0; a < ACTORS.length; a++) for (const c of ['death', 'agony'] as VoiceCat[]) for (let v = 0; v < 2; v++) voice(a, c, v);
    // o resto dos sons (relincho, pano, machado, trovão...): o primeiro de cada um, gerado na hora, travava 20–50 ms.
    // Vento, chuva e fogo já nascem no começo; trovão, sino e corvo (longos e raros) só com duas tomadas
    for (const k of SFX_KINDS) {
      if (k === 'fire' || k === 'rain' || k === 'wind') continue;
      const n = k === 'thunder' || k === 'bell' || k === 'crow' ? 2 : SFX_VARIANTS;
      for (let v = 0; v < n; v++) jobs.push(() => this.cache.has(`${k}:${v}`) || this.cache.set(`${k}:${v}`, this.toBuffer(synthSfx(k, v + 1), SFX_SR)));
    }
    const tick = () => {
      const t0 = performance.now();
      while (jobs.length && performance.now() - t0 < 6) jobs.shift()!();
      if (jobs.length) setTimeout(tick, 30);
    };
    setTimeout(tick, 200);
  }

  /** Samples do freesound convertidos por `npm run assets` (se houver). */
  private async loadSamples() {
    try {
      const r = await fetch(`${import.meta.env.BASE_URL}assets/manifest.json`);
      if (!r.ok) return;
      const m = await r.json();
      const list: string[] = m.sounds ?? [];
      for (const f of list) {
        const cat = f.split('/').pop()!.split('__')[0];
        const key = SAMPLE_CATS[cat];
        if (!key) continue;
        const data = await (await fetch(`${import.meta.env.BASE_URL}assets/${f}`)).arrayBuffer();
        const buf = await this.ctx!.decodeAudioData(data);
        if (!this.samples.has(key)) this.samples.set(key, []);
        this.samples.get(key)!.push(buf);
      }
    } catch { /* sem samples: fica no sintetizado */ }
  }

  /** Resposta ao impulso da área: ruído estéreo decaindo, reflexões iniciais, cauda escurecendo. */
  private impulse(a: Acoustic): AudioBuffer {
    const ctx = this.ctx!;
    const p = { courtyard: [1.9, 0.75, 9000], forest: [1.1, 0.35, 3500], interior: [0.8, 0.6, 7000], open: [0.6, 0.18, 4000] }[a] as [number, number, number];
    const [dur, level, bright] = p;
    const sr = ctx.sampleRate, n = Math.floor(dur * sr);
    const b = ctx.createBuffer(2, n, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        const k = Math.exp(-6.9 * t / dur);
        const cut = bright * Math.exp(-2.5 * t / dur) + 300;
        const al = 1 - Math.exp(-2 * Math.PI * cut / sr);
        lp += al * ((Math.random() * 2 - 1) - lp);
        d[i] = lp * k * level;
      }
      // reflexões iniciais (paredes)
      for (let r = 0; r < 6; r++) {
        const at = Math.floor((0.008 + Math.random() * 0.05) * sr);
        if (at < n) d[at] += (Math.random() < 0.5 ? -1 : 1) * level * (0.5 - r * 0.06);
      }
    }
    return b;
  }

  // ---------------- tocar ----------------
  private makePanner(pos: P3, ref: number, hrtf: boolean): PannerNode {
    const p = this.ctx!.createPanner();
    p.panningModel = hrtf ? 'HRTF' : 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = ref;
    p.rolloffFactor = 1.1;
    p.maxDistance = 120;
    this.setPos(p, pos);
    return p;
  }
  private setPos(p: PannerNode, v: P3) {
    if (p.positionX) { p.positionX.value = v.x; p.positionY.value = v.y; p.positionZ.value = v.z; }
    else (p as any).setPosition(v.x, v.y, v.z);
  }

  /** Efeito posicional. */
  sfx(kind: SfxKind, pos: P3, gain = 1, opts: { rate?: number; send?: number; delay?: number; hrtf?: boolean } = {}) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || this.sfxCount >= this.maxSfx || gain < 0.02) return;
    // longe demais para ouvir (abaixo de ~-44 dB, sob o vento que sempre toca): não cria fonte, ganho e panner
    // (num BR de 16 a maioria dos passos vem de >100 m) e não ocupa a vaga de um som perto
    const lp = this.listenerPos, d = Math.min(120, Math.hypot(pos.x - lp.x, pos.y - lp.y, pos.z - lp.z));
    if (d > 1.6 && gain * (1.6 / (1.6 + 1.1 * (d - 1.6))) < 0.006) return;
    const buf = this.sfxBuffer(kind);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = (opts.rate ?? 1) * (0.94 + Math.random() * 0.12);
    const g = ctx.createGain();
    g.gain.value = gain * (0.85 + Math.random() * 0.3);
    const pan = this.makePanner(pos, 1.6, (opts.hrtf ?? true) && d < this.hrtfRange);
    src.connect(g); g.connect(pan); pan.connect(this.dry);
    const send = opts.send ?? 0.25;
    if (send > 0) { const s = ctx.createGain(); s.gain.value = send; pan.connect(s); s.connect(this.wetIn); }
    this.sfxCount++;
    src.onended = () => { this.sfxCount--; src.disconnect(); g.disconnect(); pan.disconnect(); };
    src.start(ctx.currentTime + (opts.delay ?? 0));
  }

  /** Voz de um cavaleiro: prioridade, um grito por vez por cavaleiro, elmo fechado abafa. */
  voice(k: Knight, cat: VoiceCat, intensity: number, listener: P3) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const prio = VOICE_PRIO[cat];
    const head = k.body.pos[k.severed[B.Head] ? B.Chest : B.Head];
    const dist = Math.hypot(head.x - listener.x, head.y - listener.y, head.z - listener.z);
    if (cat === 'breath' && dist > 8) return;
    if (cat === 'moan' && dist > 25) return;
    const now = ctx.currentTime;
    this.voices = this.voices.filter((v) => v.end > now);
    // mesmo cavaleiro: o grito mais importante vence
    const mine = this.voices.find((v) => v.knight === k.id);
    if (mine) {
      if (mine.prio > prio) return;
      this.stopVoice(mine);
    }
    const score = (p: number, d: number) => p * 10 - d;
    if (this.voices.length >= this.maxVoices) {
      let worst: Playing | null = null, ws = Infinity;
      for (const v of this.voices) {
        const vp = v.pan.positionX ? { x: v.pan.positionX.value, y: v.pan.positionY.value, z: v.pan.positionZ.value } : head;
        const s = score(v.prio, Math.hypot(vp.x - listener.x, vp.y - listener.y, vp.z - listener.z));
        if (s < ws) { ws = s; worst = v; }
      }
      if (!worst || ws >= score(prio, dist)) return;
      this.stopVoice(worst);
    }
    const actor = k.voice % ACTORS.length;
    const buf = this.voiceBuffer(actor, cat);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const base = 0.94 + ((k.voice * 37) % 13) / 100;
    src.playbackRate.value = base * (0.96 + Math.random() * 0.08);
    const g = ctx.createGain();
    g.gain.value = (cat === 'breath' ? 0.35 : cat === 'moan' ? 0.6 : 0.85) * (0.6 + 0.4 * Math.min(1, intensity)) * (0.85 + Math.random() * 0.3);
    let head0: AudioNode = src;
    if (k.eq.helmetClosed()) {
      // elmo fechado: passa-baixa ~1,8 kHz e ressonância de caixa metálica
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1800; lp.Q.value = 1.2;
      const pk = ctx.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 720; pk.Q.value = 3; pk.gain.value = 6;
      src.connect(lp); lp.connect(pk); head0 = pk;
    }
    const pan = this.makePanner(head, 2, true);
    head0.connect(g); g.connect(pan); pan.connect(this.dry);
    const s = ctx.createGain(); s.gain.value = 0.3; pan.connect(s); s.connect(this.wetIn);
    const p: Playing = { src, gain: g, pan, knight: k.id, prio, end: now + buf.duration / src.playbackRate.value, follow: true };
    src.onended = () => { src.disconnect(); g.disconnect(); pan.disconnect(); };
    src.start();
    this.voices.push(p);
  }

  private stopVoice(v: Playing) {
    const t = this.ctx!.currentTime;
    v.gain.gain.setTargetAtTime(0, t, 0.02);
    try { v.src.stop(t + 0.1); } catch { /* já parou */ }
    v.end = t;
    this.voices = this.voices.filter((x) => x !== v);
  }

  /** Laço que acompanha a mão de um cavaleiro enquanto ele faz `act` (o update para quando a ação acaba). */
  private actLoop(k: Knight, act: string, kind: SfxKind, gain: number, rate = 1) {
    const ctx = this.ctx!;
    if (this.acts.some((a) => a.knight === k.id && a.act === act)) return;
    const src = ctx.createBufferSource();
    src.buffer = this.sfxBuffer(kind);
    src.loop = true;
    src.playbackRate.value = rate;
    const g = ctx.createGain(); g.gain.value = gain;
    const pan = this.makePanner(k.body.pos[B.HandR], 1.6, true);
    src.connect(g); g.connect(pan); pan.connect(this.dry);
    const s = ctx.createGain(); s.gain.value = 0.15; pan.connect(s); s.connect(this.wetIn);
    src.onended = () => { src.disconnect(); g.disconnect(); pan.disconnect(); s.disconnect(); };
    src.start();
    this.acts.push({ knight: k.id, act, src, g, pan, gain });
  }

  private stopAct(a: AudioEngine['acts'][number]) {
    const t = this.ctx!.currentTime;
    a.g.gain.setTargetAtTime(0, t, 0.03);
    try { a.src.stop(t + 0.15); } catch { /* já parou */ }
    this.acts = this.acts.filter((x) => x !== a);
  }

  // ---------------- ambiente ----------------
  private loop(key: string, kind: SfxKind, gain: number, pos?: P3) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.sfxBuffer(kind);
    src.loop = true;
    const g = ctx.createGain(); g.gain.value = gain;
    src.connect(g);
    let pan: PannerNode | undefined;
    if (pos) { pan = this.makePanner(pos, 2.5, false); g.connect(pan); pan.connect(this.dry); }
    else g.connect(this.ambBus);
    src.start(ctx.currentTime + Math.random() * 0.5);
    this.loops.set(key, { src, g, pan });
  }

  private startAmbience() {
    this.loop('wind', 'wind', 0.35);
    this.loop('rain', 'rain', 0);
    // fogo nas tochas e braseiros do mapa (os mais próximos; o resto some na distância)
    this.world.lights.filter((l) => l.kind !== 'window').slice(0, 8).forEach((l, i) => this.loop(`fire${i}`, 'fire', l.kind === 'torch' ? 0.25 : 0.6, l.pos));
  }

  // ---------------- quadro ----------------
  /** Ouvinte na câmera, vozes seguindo a cabeça, zumbido do jogador, ambiente aleatório. */
  update(dt: number, cam: { position: P3; forward: P3; up: P3 }, sim: Sim, player: Knight | null) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const L = ctx.listener;
    const p = cam.position, f = cam.forward, u = cam.up;
    this.listenerPos.x = p.x; this.listenerPos.y = p.y; this.listenerPos.z = p.z;
    if (L.positionX) {
      L.positionX.value = p.x; L.positionY.value = p.y; L.positionZ.value = p.z;
      L.forwardX.value = f.x; L.forwardY.value = f.y; L.forwardZ.value = f.z;
      L.upX.value = u.x; L.upY.value = u.y; L.upZ.value = u.z;
    } else { (L as any).setPosition(p.x, p.y, p.z); (L as any).setOrientation(f.x, f.y, f.z, u.x, u.y, u.z); }
    const now = ctx.currentTime;
    for (const v of this.voices) {
      if (v.end <= now || !v.follow) continue;
      const k = sim.knights[v.knight];
      if (k) this.setPos(v.pan, k.body.pos[k.severed[B.Head] ? B.Chest : B.Head]);
    }
    // laços de ação: seguem a mão; param quando a ação acaba, foi interrompida ou o cavaleiro morreu
    for (const a of [...this.acts]) {
      const k = sim.knights[a.knight];
      if (!k || k.dead || k.combat.act !== a.act) this.stopAct(a);
      else { this.setPos(a.pan, k.body.pos[B.HandR]); a.g.gain.setTargetAtTime(this.paused ? 0 : a.gain, now, 0.03); }
    }
    // zumbido: golpe no elmo abafa o mundo e apita
    // morto o zumbido não conta mais (a sim para de baixá-lo no morto: apitava até o fim da partida)
    const ring = player && !player.dead && !this.paused ? Math.min(1, player.ring / 2.5) : 0;
    this.lowpass.frequency.setTargetAtTime(ring > 0.01 ? 20000 * Math.pow(700 / 20000, ring) : 20000, now, 0.05);
    if (ring > 0.01 && !this.tin) {
      const o1 = ctx.createOscillator(), o2 = ctx.createOscillator(), g = ctx.createGain();
      o1.frequency.value = 4100; o2.frequency.value = 4170; g.gain.value = 0;
      o1.connect(g); o2.connect(g); g.connect(this.master);
      o1.start(); o2.start();
      this.tin = { o1, o2, g };
    }
    if (this.tin) {
      this.tin.g.gain.setTargetAtTime(ring * 0.045, now, 0.05);
      if (ring <= 0.01) {
        const t = this.tin;
        t.o1.onended = () => { t.o1.disconnect(); t.o2.disconnect(); t.g.disconnect(); };
        t.o1.stop(now + 0.3); t.o2.stop(now + 0.3); this.tin = null;
      }
    }
    // reverb pela área onde está a câmera (pedra no castelo, abafado na floresta, aberto nos campos)
    this.areaT -= dt;
    if (this.areaT <= 0 && this.world.areas?.length) {
      this.areaT = 0.5;
      let a: Acoustic = this.world.acoustic, best = 1e9;
      for (const ar of this.world.areas) { const d = Math.hypot(p.x - ar.x, p.z - ar.z); if (d < ar.r && ar.r < best) { best = ar.r; a = ar.acoustic; } }
      this.setAcoustic(a);
    }
    // chuva
    const rl = this.loops.get('rain');
    if (rl) rl.g.gain.setTargetAtTime(this.rain * 0.8, now, 0.5);
    // muralha de fogo: rugido grave vindo do ponto mais próximo do anel
    const br = sim.br;
    if (br) {
      let wl = this.loops.get('wall');
      if (!wl) {
        this.loop('wall', 'fire', 0, p);
        wl = this.loops.get('wall')!;
        wl.src.playbackRate.value = 0.55;
        wl.pan!.refDistance = 14; wl.pan!.maxDistance = 400; wl.pan!.rolloffFactor = 0.8;
      }
      const z = br.zone.cur, dx = p.x - z.x, dz = p.z - z.z, d = Math.hypot(dx, dz) || 1;
      const out = d > z.r;
      const wx = out ? p.x : z.x + (dx / d) * z.r, wz = out ? p.z : z.z + (dz / d) * z.r;
      this.setPos(wl.pan!, { x: wx, y: p.y + 3, z: wz });
      const dist = Math.abs(d - z.r);
      wl.g.gain.setTargetAtTime(dist < 260 ? 2.2 * Math.min(1, 30 / (dist + 10)) + (out ? 1.2 : 0) : 0, now, 0.3);
    } else this.loops.get('wall')?.g.gain.setTargetAtTime(0, now, 0.2);
    // corvos e sino ao longe
    this.ambT.crow -= dt; this.ambT.bell -= dt;
    const far = (d: number) => { const a = Math.random() * Math.PI * 2; return { x: p.x + Math.cos(a) * d, y: p.y + 8, z: p.z + Math.sin(a) * d }; };
    if (this.ambT.crow <= 0) { this.ambT.crow = 18 + Math.random() * 35; this.sfx('crow', far(25 + Math.random() * 30), 0.5, { hrtf: false, send: 0.4 }); }
    if (this.ambT.bell <= 0) { this.ambT.bell = 70 + Math.random() * 80; this.sfx('bell', far(120), 1.6, { hrtf: false, send: 0.6 }); }
  }

  // ---------------- eventos ----------------
  onEvents(events: SimEvent[], sim: Sim, listener: P3) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const step = this.acoustic === 'courtyard' ? 'stepStone' : this.acoustic === 'interior' ? 'stepWood' : 'stepMud';
    const stepFor = (s: string): SfxKind => s === 'stone' || s === 'metal' ? 'stepStone' : s === 'wood' ? 'stepWood' : s === 'water' ? 'stepWater' : s === 'auto' ? step : 'stepMud';
    for (const e of events) {
      switch (e.type) {
        case 'swing': this.sfx(e.charged || e.weapon === 'montante' || e.weapon === 'axe' ? 'whooshHeavy' : 'whoosh', e.pos, Math.min(0.8, e.speed / 14), { send: 0.1 }); break;
        case 'clash': {
          const vol = Math.min(1, 0.45 + e.speed / 14);
          // no escudo: madeira dá baque surdo, couro amassa, o broquel de aço soa como sino curto
          if (e.shield === 3) { this.sfx('stepWood', e.pos, vol, { rate: 0.55, send: 0.3 }); this.sfx('kick', e.pos, vol * 0.7, { rate: 0.9, send: 0.2 }); }
          else if (e.shield === 2) this.sfx('dent', e.pos, vol * 0.8, { rate: 1.15, send: 0.3 });
          else if (e.shield === 1) { if (!e.parry) this.sfx('clash', e.pos, vol, { rate: 0.85, send: 0.4 }); }
          else if (!e.parry) this.sfx('clash', e.pos, vol, { send: 0.35 });
          break;
        }
        case 'shieldBreak':
          this.sfx('stepWood', e.pos, 1, { rate: 0.42, send: 0.4 });
          this.sfx('creak', e.pos, 0.8, { rate: 2.2, send: 0.3 });
          if (e.shield === 1) this.sfx('clank', e.pos, 0.8, { rate: 0.8, send: 0.3 });
          break;
        case 'parry':
          this.sfx(e.perfect ? 'parryPerfect' : 'parry', e.pos, e.perfect ? 1 : 0.85, { send: e.perfect ? 0.5 : 0.35 });
          break;
        case 'riposte': { const k = sim.knights[e.knight]; if (k) this.sfx('whooshHeavy', k.body.pos[B.HandR], 0.55 + (e.power - 1) * 0.8, { send: 0.12, rate: 1.15 }); break; }
        case 'hit': this.hitSound(e); break;
        case 'sever':
          this.sfx(e.region === 'neck' ? 'chop' : 'bone', e.pos, 1, { send: 0.3 });
          this.sfx('flesh', e.pos, 0.8, { rate: 0.85 });
          break;
        case 'fall': { const k = sim.knights[e.knight]; this.sfx('fall', e.pos, 0.55 + (k?.weight ?? 0.5) * 0.4, { send: 0.3 }); break; }
        case 'roll': this.sfx('roll', e.pos, 0.6); break;
        case 'getup': { const k = sim.knights[e.knight]; if (k) this.sfx('clank', k.body.pos[B.Pelvis], 0.35); break; }
        case 'footstep': this.sfx(stepFor(e.surface), e.pos, (e.surface === 'water' ? 0.4 : 0.22) + e.heavy * 0.3, { send: 0.12, hrtf: false }); break;
        case 'grab': {
          // mão de ferro no colarinho: chocalho da armadura; no vazio, só o ar
          if (e.ok) { this.sfx('mail', e.pos, 0.7, { rate: 0.9, send: 0.2 }); this.sfx('clank', e.pos, 0.55, { rate: 0.85 }); }
          else this.sfx('whoosh', e.pos, 0.3, { rate: 0.7 });
          break;
        }
        case 'grapple': {
          if (e.move === 'release') break;
          if (e.move === 'break' || !e.ok) { this.sfx('clank', e.pos, 0.6, { rate: 1.1 }); this.sfx('mail', e.pos, 0.5); break; }
          if (e.move === 'throw') { this.sfx('mail', e.pos, 0.9, { rate: 0.75 }); this.sfx('whooshHeavy', e.pos, 0.45, { rate: 0.7 }); }
          else if (e.move === 'shove') this.sfx('kick', e.pos, 0.85, { send: 0.2 });
          else if (e.move === 'disarm') this.sfx('clank', e.pos, 0.7, { rate: 1.2 });
          break;
        }
        case 'disarm': { const k = sim.knights[e.knight]; if (k) this.sfx('drop', k.body.pos[B.HandR], 0.7, { delay: 0.45 }); break; }
        case 'voice': { const k = sim.knights[e.knight]; if (k && !(k.severed[B.Head] && e.cat !== 'choke')) this.voice(k, e.cat, e.intensity, listener); break; }
        case 'loot': {
          const k = sim.knights[e.knight];
          if (!k) break;
          const at = k.body.pos[B.Pelvis];
          if (e.kind === 'corpse') this.sfx('mail', at, 0.45, { rate: 0.8 });
          else if (e.kind !== 'weapon' && e.kind !== 'barrel' && e.kind !== 'cart') this.sfx('creak', at, 0.8, { send: 0.25 });
          else this.sfx('stepWood', at, 0.5);
          break;
        }
        case 'pickup': { const k = sim.knights[e.knight]; if (k) this.sfx(/Bandagem|Elixir/.test(e.item) ? 'roll' : 'clank', k.body.pos[B.Chest], 0.35); break; }
        case 'announce': for (let i = 0; i < 3; i++) this.sfx('bell', { x: listener.x + 60, y: listener.y + 20, z: listener.z + 90 }, 1.5, { delay: i * 1.6, hrtf: false, send: 0.6 }); break;
        case 'horse': {
          const g = Math.min(1, 0.3 + e.speed / 12);
          switch (e.what) {
            case 'hoof': this.sfx('hoof', e.pos, 0.25 + g * 0.45, { send: 0.12, rate: 0.9 + Math.random() * 0.2 }); break;
            case 'stomp': this.sfx('hoof', e.pos, 1, { send: 0.2, rate: 0.8 }); this.sfx('kick', e.pos, 0.6); break;
            case 'trample': this.sfx('fall', e.pos, 1, { send: 0.3 }); this.sfx('bone', e.pos, 0.6, { delay: 0.05 }); this.sfx('hoof', e.pos, 1, { delay: 0.1, rate: 0.85 }); break;
            case 'crash': this.sfx('fall', e.pos, 0.9, { send: 0.3 }); this.sfx('clank', e.pos, 0.6); this.sfx('neigh', e.pos, 0.7, { delay: 0.15, rate: 1.15 }); break;
            case 'neigh': this.sfx('neigh', e.pos, 0.8, { send: 0.35, rate: 0.9 + Math.random() * 0.2 }); break;
            case 'hurt': this.sfx('snort', e.pos, 0.8, { send: 0.2, rate: 1.2 }); break;
            case 'scream': this.sfx('neigh', e.pos, 1, { send: 0.4, rate: 1.3 }); break;
            case 'death': this.sfx('neigh', e.pos, 0.9, { send: 0.4, rate: 0.75 }); this.sfx('fall', e.pos, 1, { delay: 0.8, send: 0.35, rate: 0.7 }); break;
          }
          break;
        }
        case 'cast': {
          // cajado: zumbido grave crescendo na mão
          const k = sim.knights[e.knight];
          if (k) this.sfx('whoosh', k.body.pos[B.HandR], e.spell === 'wave' ? 0.5 : 0.3, { rate: e.spell === 'wave' ? 0.4 : 0.5, send: 0.35 });
          break;
        }
        case 'emberBurst':
          this.sfx('whoosh', e.pos, 0.6, { rate: 0.6, send: 0.35 });
          if (e.what !== 'air') this.sfx('fall', e.pos, 0.55, { rate: 1.4, send: 0.3 });
          break;
        case 'wave':
          this.sfx('thunder', e.pos, 0.75, { rate: 1.8, send: 0.45 });
          this.sfx('whoosh', e.pos, 0.9, { rate: 0.5, send: 0.35 });
          break;
        case 'arrowShot':
          if (e.ember) {
            // brasa: sopro de fogo saindo do cristal
            this.sfx('whoosh', e.pos, 0.7, { rate: 0.75, send: 0.25 });
            this.sfx('whoosh', e.pos, 0.45, { rate: 1.3, delay: 0.03, send: 0.2 });
            break;
          }
          if (e.bolt) {
            // besta: o arco de aço estala seco, o virote zune grave
            this.sfx('clank', e.pos, 0.7, { rate: 1.5, send: 0.2 });
            this.sfx('creak', e.pos, 0.6, { rate: 1.2, send: 0.15 });
            this.sfx('whoosh', e.pos, 0.6, { rate: 1.2, send: 0.18 });
            break;
          }
          // corda batendo no braço do arco + o assobio da flecha
          this.sfx('creak', e.pos, 0.35 + e.power * 0.3, { rate: 1.9, send: 0.12 });
          this.sfx('whoosh', e.pos, 0.3 + e.power * 0.4, { rate: 1.6, send: 0.15 });
          break;
        case 'arrowStick':
          if (e.what === 'glance') this.sfx('scrape', e.pos, 0.6, { rate: 1.4, send: 0.3 });
          else if (e.what === 'break') this.sfx('stepWood', e.pos, 0.6, { rate: 1.5, send: 0.2 });
          else if (e.what === 'wall' || e.what === 'shield') this.sfx('stepWood', e.pos, 0.75, { rate: e.what === 'shield' ? 1.0 : 1.2, send: 0.3 });
          else if (e.what === 'ground') this.sfx('stepMud', e.pos, 0.45, { rate: 1.4, send: 0.1 });
          break;
        case 'reload': {
          // besta: a manivela estala enquanto arma; no fim, o trinquete prende a corda
          const k = sim.knights[e.knight];
          if (!k) break;
          if (!e.done && k.combat.act === 'reload') this.actLoop(k, 'reload', 'ratchet', 0.45, Math.min(1.6, Math.max(0.7, BOLT.reloadSec / Math.max(0.1, k.combat.dur))));
          else if (e.done) this.sfx('clank', k.body.pos[B.HandR], 0.5, { rate: 1.6, send: 0.15 });
          break;
        }
        case 'bandage': {
          const k = sim.knights[e.knight];
          if (!k) break;
          if (e.phase === 'start' && k.combat.act === 'bandage') this.actLoop(k, 'bandage', 'cloth', 0.5);
          else if (e.phase === 'done') this.sfx('mail', k.body.pos[B.Chest], 0.2, { rate: 0.6 });
          break;
        }
        case 'drink': {
          // elixir: a rolha e os goles acompanham o gole (param se for interrompido)
          const k = sim.knights[e.knight];
          if (k && e.phase === 'start' && k.combat.act === 'drink') this.actLoop(k, 'drink', 'gulp', 0.6);
          break;
        }
        case 'arrowPickup': { const k = sim.knights[e.knight]; if (k) this.sfx('stepWood', k.body.pos[B.HandR], 0.25, { rate: 1.6 }); break; }
        case 'horseHit': this.sfx(e.kind === 'blunt' ? 'bone' : e.kind === 'thrust' ? 'stab' : 'flesh', e.pos, Math.min(1, 0.4 + e.damage / 40), { send: 0.15 }); break;
        case 'mount': { const k = sim.knights[e.knight]; if (k) this.sfx(e.thrown ? 'fall' : 'clank', k.pos, e.thrown ? 0.8 : 0.35, { send: 0.3 }); break; }
        case 'thunder': this.sfx('thunder', { x: listener.x, y: listener.y + 30, z: listener.z }, 1.4 * e.intensity, { delay: e.delay, hrtf: false, send: 0.5 }); break;
        default: break;
      }
    }
  }

  private hitSound(e: Extract<SimEvent, { type: 'hit' }>) {
    const p = e.pos;
    if (e.kind === 'kick') { this.sfx('kick', p, 0.8); return; }
    const flesh = !e.deflected && (e.armorLayer === 'gambeson' || e.gap);
    if (e.spark || e.armorLayer === 'plate') {
      if (e.dent > 0.25 || e.kind === 'blunt') this.sfx('dent', p, Math.min(1, 0.55 + e.speed / 25), { send: 0.35 });
      else this.sfx('scrape', p, Math.min(1, 0.5 + e.speed / 25), { send: 0.3 });
    } else if (e.armorLayer === 'mail') this.sfx('mail', p, e.kind === 'thrust' ? 0.9 : 0.6);
    if (flesh || (!e.deflected && e.damage > 8)) {
      this.sfx(e.kind === 'thrust' ? 'stab' : e.kind === 'blunt' ? 'kick' : 'flesh', p, Math.min(1, 0.4 + e.damage / 40), { send: 0.2 });
      if (e.damage > 35) this.sfx('bone', p, Math.min(1, e.damage / 60), { delay: 0.01 });
      if (e.riposte && e.damage > 8) this.sfx('chop', p, Math.min(0.8, 0.3 + e.damage / 60), { delay: 0.005, send: 0.25 });
    }
  }

  /** Para os testes: quantos buffers sintetizados já existem. */
  get cached() { return this.cache.size; }
}

export { SFX_KINDS, LOOPS };
