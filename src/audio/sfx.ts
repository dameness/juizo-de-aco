// Efeitos sintetizados: síntese modal para o aço (modos inarmônicos amortecidos), ruído filtrado para carne, chuva,
// fogo e vento. Tudo determinístico pela semente (variações sem repetir) e puro (roda no Node para prévias).
import { Biquad, OnePole, addMode, addNoiseBurst, fadeEdges, normalize, rng, softClip, type Rand } from './dsp.ts';

export type SfxKind =
  | 'clash' | 'parry' | 'parryPerfect' | 'scrape' | 'dent' | 'flesh' | 'stab' | 'bone' | 'mail' | 'chop'
  | 'whoosh' | 'whooshHeavy' | 'stepMud' | 'stepStone' | 'stepWood' | 'stepWater' | 'fall' | 'kick' | 'roll' | 'clank' | 'drop'
  | 'fire' | 'rain' | 'wind' | 'thunder' | 'crow' | 'bell' | 'creak' | 'hoof' | 'neigh' | 'snort' | 'ratchet' | 'cloth' | 'gulp';
export const SFX_KINDS: SfxKind[] = ['clash', 'parry', 'parryPerfect', 'scrape', 'dent', 'flesh', 'stab', 'bone', 'mail', 'chop', 'whoosh', 'whooshHeavy',
  'stepMud', 'stepStone', 'stepWood', 'stepWater', 'fall', 'kick', 'roll', 'clank', 'drop', 'fire', 'rain', 'wind', 'thunder', 'crow', 'bell', 'creak', 'hoof', 'neigh', 'snort',
  'ratchet', 'cloth', 'gulp'];
/** Sons em laço (ambiente). */
export const LOOPS: SfxKind[] = ['fire', 'rain', 'wind', 'ratchet', 'cloth'];

export const SFX_SR = 44100;

const buf = (sec: number, sr = SFX_SR) => new Float32Array(Math.ceil(sec * sr));
const r2 = (R: Rand, a: number, b: number) => a + (b - a) * R();

/** Lâmina: barra fina, modos inarmônicos agudos. */
function bladeModes(out: Float32Array, sr: number, at: number, R: Rand, amp: number, ring: number, base = 1) {
  const f = [1180, 2290, 3150, 4370, 5860, 7240, 9050].map((x) => x * base * r2(R, 0.9, 1.1));
  const d = [0.9, 0.7, 0.55, 0.42, 0.32, 0.22, 0.15];
  const a = [0.5, 0.7, 0.55, 0.45, 0.3, 0.22, 0.12];
  for (let i = 0; i < f.length; i++) addMode(out, sr, at, f[i], amp * a[i] * r2(R, 0.6, 1.2), d[i] * ring * r2(R, 0.8, 1.2), R() * 6.28);
}

/** Placa de armadura: chapa curva, modos mais graves e mais amortecidos. */
function plateModes(out: Float32Array, sr: number, at: number, R: Rand, amp: number, ring: number, base = 1) {
  const f = [420, 760, 1130, 1580, 2210, 3050, 3900].map((x) => x * base * r2(R, 0.88, 1.12));
  const d = [0.35, 0.3, 0.26, 0.2, 0.15, 0.11, 0.08];
  const a = [0.8, 0.65, 0.6, 0.45, 0.35, 0.22, 0.14];
  for (let i = 0; i < f.length; i++) addMode(out, sr, at, f[i], amp * a[i] * r2(R, 0.6, 1.2), d[i] * ring * r2(R, 0.8, 1.2), R() * 6.28);
}

/** Baque grave com queda de altura (corpo, chão). */
function thump(out: Float32Array, sr: number, at: number, f0: number, amp: number, dur: number) {
  let ph = 0;
  const n = Math.min(out.length - at, Math.ceil(dur * sr));
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = f0 * (1 + 1.5 * Math.exp(-t * 40));
    ph += (2 * Math.PI * f) / sr;
    out[at + i] += Math.sin(ph) * amp * Math.exp(-t / (dur * 0.3)) * Math.min(1, i / (0.001 * sr));
  }
}

/** Ruído úmido (carne): faixa média com modulação irregular. */
function wet(out: Float32Array, sr: number, at: number, dur: number, amp: number, R: Rand, center = 900) {
  const bp = new Biquad(sr).set('bp', center, 0.9), lp = new OnePole(sr, 2500);
  const n = Math.min(out.length - at, Math.ceil(dur * sr));
  let am = 1, amT = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if (t > amT) { am = 0.3 + R() * 0.9; amT = t + 0.006 + R() * 0.02; }
    const e = Math.exp(-t / (dur * 0.35)) * Math.min(1, i / (0.003 * sr));
    out[at + i] += lp.run(bp.run(R() * 2 - 1)) * amp * am * e * 3;
  }
}

/** Estalos (osso partindo, cascalho). */
function cracks(out: Float32Array, sr: number, at: number, count: number, span: number, f: number, amp: number, R: Rand) {
  for (let k = 0; k < count; k++) {
    const st = at + Math.floor(R() * span * sr);
    addNoiseBurst(out, sr, st, 0.012 + R() * 0.012, f * r2(R, 0.7, 1.4), 2.5, amp * r2(R, 0.5, 1), R, 0.0005);
  }
}

export function synthSfx(kind: SfxKind, seed: number): Float32Array {
  const sr = SFX_SR;
  const R = rng(seed * 2654435761 + SFX_KINDS.indexOf(kind) * 97);
  let o: Float32Array;
  switch (kind) {
    case 'clash': {
      o = buf(1.4);
      addNoiseBurst(o, sr, 0, 0.012, 5200, 1.2, 0.9, R, 0.0003);
      bladeModes(o, sr, 0, R, 0.25, 1);
      bladeModes(o, sr, Math.floor(r2(R, 0.002, 0.006) * sr), R, 0.18, 0.8, r2(R, 0.92, 1.08));
      thump(o, sr, 0, 190, 0.35, 0.05);
      break;
    }
    case 'parry': {
      o = buf(1.7);
      addNoiseBurst(o, sr, 0, 0.01, 6000, 1.2, 0.8, R, 0.0003);
      bladeModes(o, sr, 0, R, 0.3, 1.5, 1.05);
      // raspão da lâmina deslizando (shing)
      const bp = new Biquad(sr).set('bp', 4000, 6);
      const n = Math.floor(0.22 * sr);
      for (let i = 0; i < n; i++) {
        const t = i / n;
        if (i % 256 === 0) bp.set('bp', 3000 + 3500 * t, 8);
        o[i + Math.floor(0.01 * sr)] += bp.run(R() * 2 - 1) * 0.5 * Math.sin(Math.PI * t);
      }
      break;
    }
    case 'parryPerfect': {
      // aparo em cima da hora: estalo seco, aço tinindo longo e claro (duas lâminas vibrando), raspão que sobe e um
      // baque grave do corpo do outro sendo jogado para trás
      o = buf(2.6);
      addNoiseBurst(o, sr, 0, 0.008, 7000, 1.4, 1.0, R, 0.0002);
      bladeModes(o, sr, 0, R, 0.34, 2.6, 1.12);
      bladeModes(o, sr, Math.floor(0.004 * sr), R, 0.22, 2.1, 0.94);
      // batimento: dois modos agudos quase iguais (tinido que "canta")
      addMode(o, sr, 0, 3520, 0.16, 1.9, 0);
      addMode(o, sr, 0, 3531, 0.16, 1.9, 1.3);
      const bp = new Biquad(sr).set('bp', 3000, 7);
      const n = Math.floor(0.3 * sr);
      for (let i = 0; i < n; i++) {
        const t = i / n;
        if (i % 256 === 0) bp.set('bp', 2600 + 5200 * t * t, 9);
        o[i + Math.floor(0.006 * sr)] += bp.run(R() * 2 - 1) * 0.55 * Math.sin(Math.PI * t) * (1 - t * 0.4);
      }
      thump(o, sr, Math.floor(0.012 * sr), 120, 0.4, 0.09);
      break;
    }
    case 'scrape': {
      // lâmina resvalando na placa: chiado granulado com ressonâncias da chapa
      o = buf(0.7);
      const n = Math.floor(r2(R, 0.12, 0.26) * sr);
      const bps = [900, 1650, 2750, 4200].map((f) => new Biquad(sr).set('bp', f * r2(R, 0.9, 1.1), 14));
      let g = 1, gT = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        if (t > gT) { g = 0.2 + R(); gT = t + 0.002 + R() * 0.006; }
        const x = (R() * 2 - 1) * g;
        let y = 0; for (const b of bps) y += b.run(x);
        o[i] += y * 1.4 * Math.sin(Math.PI * Math.min(1, i / n)) ;
      }
      plateModes(o, sr, 0, R, 0.12, 0.8, 1.3);
      addNoiseBurst(o, sr, 0, 0.01, 4500, 1.5, 0.5, R, 0.0003);
      break;
    }
    case 'dent': {
      // pancada que amassa: baque, chapa vibrando e estalo
      o = buf(1.0);
      thump(o, sr, 0, r2(R, 90, 140), 0.9, 0.12);
      plateModes(o, sr, 0, R, 0.35, 1, r2(R, 0.85, 1.1));
      addNoiseBurst(o, sr, 0, 0.02, 2600, 1, 0.8, R, 0.0005);
      cracks(o, sr, 0, 3, 0.02, 1800, 0.3, R);
      break;
    }
    case 'flesh': {
      o = buf(0.5);
      addNoiseBurst(o, sr, 0, 0.09, 2400, 0.8, 0.6, R, 0.001);
      wet(o, sr, Math.floor(0.008 * sr), r2(R, 0.18, 0.3), 0.9, R, r2(R, 700, 1100));
      thump(o, sr, 0, r2(R, 70, 100), 0.6, 0.08);
      break;
    }
    case 'stab': {
      o = buf(0.6);
      addNoiseBurst(o, sr, 0, 0.03, 3200, 1.5, 0.5, R, 0.0005);
      thump(o, sr, 0, 110, 0.5, 0.06);
      wet(o, sr, Math.floor(0.02 * sr), 0.35, 1, R, 600);
      cracks(o, sr, Math.floor(0.03 * sr), 2, 0.05, 1400, 0.2, R);
      break;
    }
    case 'bone': {
      o = buf(0.6);
      cracks(o, sr, 0, 5 + Math.floor(R() * 4), 0.05, 2400, 0.8, R);
      addNoiseBurst(o, sr, 0, 0.05, 520, 2, 0.7, R, 0.0005);
      thump(o, sr, 0, 160, 0.4, 0.05);
      wet(o, sr, Math.floor(0.02 * sr), 0.2, 0.4, R, 800);
      break;
    }
    case 'mail': {
      // estocada furando a malha: anéis tilintando + baque
      o = buf(0.6);
      const span = 0.09;
      for (let k = 0; k < 34; k++) {
        const at = Math.floor(R() * span * sr);
        addMode(o, sr, at, r2(R, 3000, 9500), r2(R, 0.03, 0.09), r2(R, 0.015, 0.05), R() * 6.28);
      }
      thump(o, sr, 0, 120, 0.5, 0.07);
      wet(o, sr, Math.floor(0.02 * sr), 0.2, 0.6, R, 700);
      break;
    }
    case 'chop': {
      // decapitação: golpe pesado, osso, carne e um jato úmido chiando
      o = buf(1.4);
      thump(o, sr, 0, 80, 1, 0.16);
      cracks(o, sr, 0, 6, 0.04, 2000, 0.7, R);
      wet(o, sr, 0, 0.35, 1, R, 800);
      const lp = new OnePole(sr, 1800), hp = new Biquad(sr).set('hp', 400, 0.7);
      const st = Math.floor(0.08 * sr), n = Math.floor(1.1 * sr);
      for (let i = 0; i < n && st + i < o.length; i++) {
        const t = i / n;
        const puls = 0.5 + 0.5 * Math.max(0, Math.sin(t * 6.28 * 3.2));
        o[st + i] += hp.run(lp.run(R() * 2 - 1)) * 0.5 * (1 - t) * puls;
      }
      break;
    }
    case 'whoosh':
    case 'whooshHeavy': {
      const heavy = kind === 'whooshHeavy';
      const d = heavy ? r2(R, 0.42, 0.55) : r2(R, 0.25, 0.34);
      o = buf(d + 0.05);
      const bp = new Biquad(sr), n = Math.floor(d * sr);
      const f0 = heavy ? 220 : 380, f1 = heavy ? 900 : 1500;
      for (let i = 0; i < n; i++) {
        const t = i / n;
        const bell = Math.pow(Math.sin(Math.PI * t), 1.6);
        if (i % 128 === 0) bp.set('bp', f0 + (f1 - f0) * Math.sin(Math.PI * Math.min(1, t * 1.1)), heavy ? 1.6 : 2.2);
        o[i] += bp.run(R() * 2 - 1) * bell * 1.4;
      }
      break;
    }
    case 'stepMud': case 'stepStone': case 'stepWood': case 'stepWater': {
      o = buf(0.35);
      if (kind === 'stepWater') {
        // pé entrando na água rasa: baque abafado, respingo agudo e gotas caindo
        thump(o, sr, 0, 60, 0.4, 0.06); wet(o, sr, 0, 0.18, 0.7, R, 1600);
        addNoiseBurst(o, sr, Math.floor(0.01 * sr), 0.14, 5200, 0.8, 0.35, R, 0.002);
        for (let k = 0; k < 5; k++) addMode(o, sr, Math.floor(r2(R, 0.05, 0.25) * sr), r2(R, 900, 2200), 0.06, 0.02);
      } else if (kind === 'stepMud') { thump(o, sr, 0, 75, 0.6, 0.07); wet(o, sr, 0, 0.12, 0.5, R, 450); }
      else if (kind === 'stepStone') { thump(o, sr, 0, 110, 0.6, 0.04); addNoiseBurst(o, sr, 0, 0.03, 3000, 1, 0.5, R, 0.0005); cracks(o, sr, 0, 3, 0.03, 4000, 0.15, R); }
      else { thump(o, sr, 0, 95, 0.6, 0.06); addMode(o, sr, 0, r2(R, 190, 230), 0.25, 0.06); addMode(o, sr, 0, r2(R, 430, 480), 0.15, 0.04); }
      // armadura tilintando no passo
      for (let k = 0; k < 3; k++) plateModes(o, sr, Math.floor(r2(R, 0.005, 0.05) * sr), R, 0.03, 0.25, r2(R, 1.4, 2.4));
      break;
    }
    case 'fall': {
      o = buf(1.3);
      thump(o, sr, 0, 62, 1, 0.22);
      wet(o, sr, 0, 0.2, 0.3, R, 400);
      for (let k = 0; k < 9; k++) plateModes(o, sr, Math.floor(r2(R, 0, 0.35) * sr), R, r2(R, 0.04, 0.12), 0.5, r2(R, 0.8, 1.8));
      addNoiseBurst(o, sr, 0, 0.25, 600, 0.6, 0.3, R, 0.002, 'lp');
      break;
    }
    case 'kick': {
      o = buf(0.5);
      thump(o, sr, 0, 85, 1, 0.09);
      plateModes(o, sr, 0, R, 0.12, 0.6, 0.9);
      addNoiseBurst(o, sr, 0, 0.04, 900, 1, 0.4, R, 0.001);
      break;
    }
    case 'roll': {
      o = buf(0.9);
      for (let k = 0; k < 12; k++) plateModes(o, sr, Math.floor(r2(R, 0, 0.6) * sr), R, r2(R, 0.03, 0.08), 0.4, r2(R, 1, 2.2));
      thump(o, sr, Math.floor(0.25 * sr), 70, 0.5, 0.1);
      addNoiseBurst(o, sr, 0, 0.6, 500, 0.5, 0.25, R, 0.05, 'lp');
      break;
    }
    case 'clank': {
      o = buf(0.6);
      plateModes(o, sr, 0, R, 0.25, 0.6, r2(R, 1, 1.6));
      addNoiseBurst(o, sr, 0, 0.01, 3500, 1, 0.3, R, 0.0003);
      break;
    }
    case 'drop': {
      // espada caindo no chão
      o = buf(1.2);
      bladeModes(o, sr, 0, R, 0.15, 0.6, 0.8);
      bladeModes(o, sr, Math.floor(0.14 * sr), R, 0.07, 0.4, 0.82);
      addNoiseBurst(o, sr, 0, 0.02, 2500, 1, 0.4, R, 0.0005);
      break;
    }
    case 'fire': {
      // laço de 4 s: rugido grave + estalos
      o = buf(4);
      const lp = new OnePole(sr, 300), lp2 = new OnePole(sr, 120);
      let b = 0;
      for (let i = 0; i < o.length; i++) {
        b = b * 0.995 + (R() * 2 - 1) * 0.05; // marrom
        o[i] += lp2.run(lp.run(b)) * 6 * (0.75 + 0.25 * Math.sin(i / sr * 2.3));
      }
      cracks(o, sr, 0, 60, 3.9, 2500, 0.35, R);
      cracks(o, sr, 0, 25, 3.9, 900, 0.3, R);
      o = loopify(o, sr);
      break;
    }
    case 'rain': {
      o = buf(4);
      const hp = new Biquad(sr).set('hp', 500, 0.7), lp = new OnePole(sr, 7000);
      for (let i = 0; i < o.length; i++) o[i] += lp.run(hp.run(R() * 2 - 1)) * 0.25;
      for (let k = 0; k < 900; k++) addMode(o, sr, Math.floor(R() * (o.length - 2000)), r2(R, 1800, 6500), r2(R, 0.01, 0.05), r2(R, 0.004, 0.012), 0);
      o = loopify(o, sr);
      break;
    }
    case 'wind': {
      o = buf(6);
      const bp = new Biquad(sr);
      for (let i = 0; i < o.length; i++) {
        const t = i / sr;
        if (i % 256 === 0) bp.set('bp', 350 + 200 * Math.sin(t * 0.9) + 120 * Math.sin(t * 2.3), 1.2);
        o[i] += bp.run(R() * 2 - 1) * (0.5 + 0.35 * Math.sin(t * 0.7) + 0.15 * Math.sin(t * 1.9));
      }
      o = loopify(o, sr);
      break;
    }
    case 'thunder': {
      o = buf(7);
      addNoiseBurst(o, sr, 0, 0.25, 1800, 0.5, 0.9, R, 0.002);
      const lp = new OnePole(sr, 140), lp2 = new OnePole(sr, 90);
      let b = 0, am = 1, amT = 0;
      for (let i = 0; i < o.length; i++) {
        const t = i / sr;
        if (t > amT) { am = 0.3 + R() * 0.9; amT = t + 0.05 + R() * 0.25; }
        b = b * 0.996 + (R() * 2 - 1) * 0.06;
        o[i] += lp2.run(lp.run(b)) * 14 * am * Math.min(1, t * 6) * Math.exp(-t / 2.2);
      }
      break;
    }
    case 'crow': {
      // grasnado: 2-3 notas ásperas e anasaladas
      o = buf(1.6);
      const calls = 2 + Math.floor(R() * 2);
      for (let c = 0; c < calls; c++) {
        const at = Math.floor(c * r2(R, 0.38, 0.5) * sr), d = r2(R, 0.22, 0.32), n = Math.floor(d * sr);
        const f0 = r2(R, 420, 560);
        const fs = [new Biquad(sr).set('bp', 1300, 5), new Biquad(sr).set('bp', 2400, 6), new Biquad(sr).set('bp', 3600, 7)];
        let ph = 0;
        for (let i = 0; i < n && at + i < o.length; i++) {
          const t = i / n;
          ph += (f0 * (1 - 0.25 * t)) / sr; if (ph >= 1) ph -= 1;
          const src = (2 * ph - 1) * (0.6 + 0.4 * (R() < 0.5 ? 1 : 0)) ;
          const e = Math.sin(Math.PI * Math.min(1, t * 1.2)) ** 0.7;
          o[at + i] += (fs[0].run(src) + fs[1].run(src) * 0.7 + fs[2].run(src) * 0.4) * e;
        }
      }
      break;
    }
    case 'creak': {
      // tampa de baú / madeira velha: atrito gruda-solta (pulsos que excitam a tábua) + baque no fim
      o = buf(0.9);
      const dur = r2(R, 0.45, 0.65), f0 = r2(R, 380, 620);
      let ph = 0;
      for (let i = 0; i < dur * sr; i++) {
        const t = i / sr;
        ph += (28 + 55 * Math.sin(t / dur * Math.PI) + 12 * Math.sin(t * 31)) / sr;
        if (ph >= 1) {
          ph -= 1;
          const a = 0.05 * Math.sin(t / dur * Math.PI) * r2(R, 0.6, 1.1);
          addMode(o, sr, i, f0 * r2(R, 0.97, 1.03), a, 0.012);
          addMode(o, sr, i, f0 * 2.7 * r2(R, 0.97, 1.03), a * 0.4, 0.008);
        }
      }
      addNoiseBurst(o, sr, Math.floor(dur * sr), 0.05, 180, 1, 0.5, R, 0.002, 'lp');
      addMode(o, sr, Math.floor(dur * sr), r2(R, 110, 150), 0.25, 0.08);
      break;
    }
    case 'hoof': {
      // casco ferrado no chão: estalo seco do ferro + baque grave do peso, às vezes um segundo toque colado
      o = buf(0.35);
      addNoiseBurst(o, sr, 0, 0.008, r2(R, 1800, 2600), 1.6, 0.6, R, 0.0002);
      thump(o, sr, 0, r2(R, 70, 95), 0.9, 0.12);
      addMode(o, sr, 0, r2(R, 2400, 3100), 0.08, 0.04, 0);
      if (R() < 0.5) { const at = Math.floor(r2(R, 0.02, 0.04) * sr); addNoiseBurst(o, sr, at, 0.006, 2000, 1.4, 0.3, R, 0.0002); thump(o, sr, at, 80, 0.4, 0.08); }
      cracks(o, sr, 0, 3, 0.05, 1400, 0.15, R);
      break;
    }
    case 'neigh': {
      // relincho: fonte áspera (dente de serra com ruído) que cai de agudo para grave em trêmulos rápidos,
      // passada por três formantes de focinho comprido, com bufo no fim
      const dur = r2(R, 1.1, 1.5);
      o = buf(dur + 0.4);
      const fs = [new Biquad(sr).set('bp', 750, 4), new Biquad(sr).set('bp', 1450, 5), new Biquad(sr).set('bp', 2700, 6)];
      const hi = r2(R, 850, 1050), lo = r2(R, 380, 480), vib = r2(R, 13, 18);
      let ph = 0;
      const n = Math.floor(dur * sr);
      for (let i = 0; i < n; i++) {
        const t = i / n;
        const f0 = (hi + (lo - hi) * Math.pow(t, 0.7)) * (1 + 0.12 * Math.sin(2 * Math.PI * vib * i / sr) * (0.4 + t));
        ph += f0 / sr; if (ph >= 1) ph -= 1;
        const src = (2 * ph - 1) * 0.8 + (R() * 2 - 1) * (0.15 + 0.3 * t);
        const e = Math.min(1, t * 12) * (1 - t) ** 0.6;
        o[i] += (fs[0].run(src) + fs[1].run(src) * 0.8 + fs[2].run(src) * 0.35) * e;
      }
      addNoiseBurst(o, sr, n, 0.25, 600, 0.8, 0.5, R, 0.02, 'lp');
      break;
    }
    case 'snort': {
      // bufo: ar pelas narinas, ruído grave com tremulação dos lábios
      o = buf(0.7);
      const lp = new Biquad(sr).set('lp', 900, 0.8);
      const n = Math.floor(r2(R, 0.35, 0.55) * sr);
      for (let i = 0; i < n; i++) {
        const t = i / n;
        const flutter = 0.6 + 0.4 * Math.sin(2 * Math.PI * r2(R, 28, 32) * i / sr);
        o[i] += lp.run(R() * 2 - 1) * flutter * Math.min(1, t * 20) * (1 - t) * 1.6;
      }
      break;
    }
    case 'ratchet': {
      // manivela da besta (laço de 0,6 s): o trinquete estala na roda dentada a cada dente, a corda range tensionando
      o = buf(0.6);
      const teeth = 6, step = 0.6 / teeth;
      for (let k = 0; k < teeth; k++) {
        const at = Math.floor((k * step + r2(R, 0, 0.006)) * sr);
        addNoiseBurst(o, sr, at, 0.006, r2(R, 3200, 4200), 2, 0.55, R, 0.0002);
        addMode(o, sr, at, r2(R, 2600, 3000), 0.12, 0.025, R() * 6.28);
        addMode(o, sr, at, r2(R, 5200, 6100), 0.06, 0.015, R() * 6.28);
        thump(o, sr, at, 140, 0.12, 0.02);
      }
      // rangido grave da madeira e da corda (fraco, por baixo dos estalos)
      const bp = new Biquad(sr).set('bp', 420, 6);
      for (let i = 0; i < o.length; i++) o[i] += bp.run(R() * 2 - 1) * 0.05 * (0.6 + 0.4 * Math.sin(i / sr * 2 * Math.PI / 0.6));
      break;
    }
    case 'cloth': {
      // pano enrolando na ferida (laço de 1,2 s): roçar de linho, puxões curtos
      o = buf(1.6);
      const bp = new Biquad(sr).set('bp', 2200, 0.8), lp = new OnePole(sr, 5000);
      let g = 0.4, gT = 0;
      for (let i = 0; i < o.length; i++) {
        const t = i / sr;
        if (t > gT) { g = 0.15 + R() * (R() < 0.2 ? 1.2 : 0.5); gT = t + 0.03 + R() * 0.09; }
        o[i] += lp.run(bp.run(R() * 2 - 1)) * g * (0.7 + 0.3 * Math.sin(t * 2 * Math.PI * 1.7));
      }
      o = loopify(o, sr);
      break;
    }
    case 'gulp': {
      // elixir (dura o gole, 1,35 s): a rolha sai com um estalo oco, depois três goles (a garganta engole com um baque
      // grave e o líquido borbulha no gargalo, subindo de tom)
      o = buf(1.35);
      const pop = Math.floor(r2(R, 0.07, 0.1) * sr);
      addNoiseBurst(o, sr, pop, 0.01, r2(R, 1500, 2000), 1.4, 0.45, R, 0.0003);
      addMode(o, sr, pop, r2(R, 640, 820), 0.4, 0.05, R() * 6.28);
      for (const t0 of [0.5, 0.74, 0.98]) {
        const at = Math.floor((t0 + r2(R, -0.025, 0.025)) * sr);
        thump(o, sr, at, r2(R, 80, 105), 0.55, 0.1);
        // bolha: senoide curta subindo (o ar entrando no frasco)
        const f0 = r2(R, 380, 520), f1 = f0 * r2(R, 1.8, 2.4), dur = r2(R, 0.05, 0.08);
        const st = at + Math.floor(r2(R, 0.03, 0.06) * sr), n = Math.min(o.length - st, Math.ceil(dur * sr));
        let ph = 0;
        for (let i = 0; i < n; i++) {
          const u = i / n;
          ph += (2 * Math.PI * (f0 + (f1 - f0) * u * u)) / sr;
          o[st + i] += Math.sin(ph) * 0.22 * Math.sin(Math.PI * u);
        }
        addNoiseBurst(o, sr, at, 0.06, r2(R, 500, 700), 1.2, 0.12, R, 0.004);
      }
      break;
    }
    case 'bell': {
      o = buf(7);
      const f = r2(R, 180, 240);
      const ratios = [0.5, 1, 1.183, 1.506, 2, 2.514, 2.662, 3.011, 4.166];
      const dec = [6, 4.5, 3.8, 3, 2.6, 1.8, 1.6, 1.2, 0.8];
      for (let i = 0; i < ratios.length; i++) addMode(o, sr, 0, f * ratios[i], 0.3 / (1 + i * 0.3), dec[i], R() * 6.28);
      addNoiseBurst(o, sr, 0, 0.02, 2000, 1, 0.3, R, 0.0005);
      // distante: tira o agudo
      const lp = new OnePole(sr, 1600);
      for (let i = 0; i < o.length; i++) o[i] = lp.run(o[i]);
      break;
    }
  }
  if (!LOOPS.includes(kind)) fadeEdges(o, sr, 0.0005, 0.03);
  normalize(o, 0.9);
  if (kind === 'chop' || kind === 'dent' || kind === 'fall') { softClip(o, 1.5); normalize(o, 0.9); }
  return o;
}

/** Cruza o fim com o começo para o laço não estalar. */
function loopify(o: Float32Array, sr: number) {
  const x = Math.floor(0.25 * sr);
  for (let i = 0; i < x; i++) {
    const a = i / x;
    o[i] = o[i] * a + o[o.length - x + i] * (1 - a);
  }
  return o.subarray(0, o.length - x);
}
