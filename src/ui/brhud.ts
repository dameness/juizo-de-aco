// HUD do battle royale (por cima do HUD do duelo): vivos e abates, a muralha (tempo e direção), mapa, o que E faz,
// armas no cinto, saque em andamento, abates no canto, anúncios, espectador e a tela de resultado. Só lê a sim.
import { deathReminder } from './hud.ts';
import { invFailText } from './invpanel.ts';
import type { Sim } from '../sim/sim.ts';
import type { Knight } from '../sim/knight/knight.ts';
import type { SimEvent } from '../sim/events.ts';
import type { WorldDef } from '../sim/world/types.ts';
import { ZONE_STAGES } from '../sim/br/zone.ts';
import { WEAPONS, QUALITIES } from '../sim/data.ts';
import type { WeaponItem } from '../sim/knight/equipment.ts';
import { deathText } from '../game/match.ts';

const REGION_NAME: Record<string, string> = {
  head: 'cabeça', neck: 'pescoço', torso: 'tronco', groin: 'virilha', armR: 'braço', armL: 'braço', forearmR: 'antebraço', forearmL: 'antebraço',
  handR: 'mão', handL: 'mão', thighR: 'coxa', thighL: 'coxa', shinR: 'perna', shinL: 'perna', footR: 'pé', footL: 'pé',
};

/** Frase do abate no canto (e na tela de resultado). */
export function killLine(sim: Sim, e: { knight: number; killer: number; cause: string; region: string }): string {
  const v = sim.knights[e.knight]?.name ?? '?';
  const k = e.killer >= 0 && e.killer !== e.knight ? sim.knights[e.killer]?.name ?? '?' : null;
  switch (e.cause) {
    case 'decap': return k ? `${k} decapitou ${v}` : `${v} perdeu a cabeça`;
    case 'execution': return k ? `${k} executou ${v}` : `${v} foi executado`;
    case 'fire': return k ? `${k} jogou ${v} no fogo` : `${v} queimou na muralha`;
    case 'bleed': return k ? `${v} sangrou até a morte (${k})` : `${v} sangrou até a morte`;
    case 'horse': return k ? `${k} passou o cavalo por cima de ${v}` : `${v} morreu pisoteado`;
    default: return k ? `${k} matou ${v} · ${deathText(e.cause, e.region)}` : `${v} morreu`;
  }
}

/** Como você morreu, para a tela de resultado. */
function deathPhrase(cause: string, region: string): string {
  if (cause === 'fire') return 'queimado na muralha de fogo';
  return deathText(cause, region);
}

function weaponLabel(w: WeaponItem | null): string {
  if (!w) return '—';
  const q = w.quality === 'common' ? '' : ` ${QUALITIES[w.quality].name.toLowerCase()}`;
  return `${WEAPONS[w.type].name}${q}`;
}

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const fmt = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;

export class BrHud {
  readonly root: HTMLDivElement;
  private els: Record<string, HTMLElement> = {};
  private map: HTMLCanvasElement;
  private mapBg: HTMLCanvasElement | null = null;
  private mapScale = 1;
  private feed: { el: HTMLElement; t: number }[] = [];
  private pickups: { el: HTMLElement; t: number }[] = [];
  private announceT = 0;
  private shown = false;
  private resultShown = false;
  /** bandagens do jogador enquanto vivo (na morte elas passam para o corpo) */
  private bandsLeft = 0;
  private last: Record<string, string> = {};
  onNew: () => void = () => {};
  onMenu: () => void = () => {};
  onWatch: () => void = () => {};

  constructor() {
    const r = document.createElement('div');
    r.id = 'brhud';
    r.className = 'hidden';
    r.innerHTML = `
      <div class="br-vignette"></div>
      <div class="br-top"><span class="br-alive"></span><span class="br-kills"></span></div>
      <div class="br-zone"><span class="br-zone-t"></span><span class="br-zone-dir"><i></i><b></b></span></div>
      <div class="br-feed"></div>
      <div class="br-announce"></div>
      <canvas class="br-map" width="200" height="200"></canvas>
      <div class="br-pick"></div>
      <div class="br-prompt"><kbd>E</kbd><span></span><em class="br-inv-k"><kbd>I</kbd> inventário</em></div>
      <div class="br-belt"><div data-s="0"><kbd>1</kbd><span></span></div><div data-s="1"><kbd>2</kbd><span></span></div><div data-s="2"><kbd>3</kbd><span></span></div></div>
      <div class="br-spec"></div>
      <div class="br-result hidden">
        <h1></h1><h2></h2><h3></h3><p class="end-tip hidden"></p>
        <div class="end-stats"></div>
        <div class="br-regions"></div>
        <div class="end-buttons"><button data-a="new">Nova partida <kbd>R</kbd></button><button data-a="watch">Assistir <kbd>Espaço</kbd></button><button data-a="menu">Menu <kbd>Esc</kbd></button></div>
      </div>`;
    document.getElementById('ui')!.appendChild(r);
    this.root = r;
    const q = (s: string) => r.querySelector(s) as HTMLElement;
    for (const k of ['br-alive', 'br-kills', 'br-zone', 'br-zone-t', 'br-zone-dir', 'br-vignette', 'br-feed', 'br-announce', 'br-pick', 'br-prompt', 'br-belt', 'br-spec', 'br-result', 'br-regions'])
      this.els[k] = q(`.${k}`);
    this.els.dirArrow = q('.br-zone-dir i');
    this.els.dirText = q('.br-zone-dir b');
    this.els.promptText = q('.br-prompt span');
    this.map = q('.br-map') as HTMLCanvasElement;
    r.addEventListener('click', (e) => {
      const a = (e.target as HTMLElement).closest('button')?.dataset.a;
      if (a === 'new') this.onNew();
      else if (a === 'menu') this.onMenu();
      else if (a === 'watch') this.onWatch();
    });
  }

  show(v: boolean) {
    this.shown = v;
    this.root.classList.toggle('hidden', !v);
    document.body.classList.toggle('br-on', v); // painel de teclas sobe para não cobrir o mapa
    if (!v) this.hideResult();
  }
  get visible() { return this.shown; }
  get resultVisible() { return this.resultShown; }

  /** Fundo do mapa: relevo sombreado, rio, casas e muralhas (uma vez por partida). */
  setWorld(w: WorldDef) {
    this.feed.forEach((f) => f.el.remove()); this.feed = [];
    this.pickups.forEach((f) => f.el.remove()); this.pickups = [];
    this.last = {};
    const N = this.map.width;
    const R = w.radius + 20;
    this.mapScale = N / (2 * R);
    const c = document.createElement('canvas');
    c.width = c.height = N;
    const g = c.getContext('2d')!;
    const img = g.createImageData(N, N);
    const t = w.terrain;
    const hAt = (x: number, z: number) => {
      if (!t) return 0;
      const fx = Math.max(0, Math.min(t.res - 1, ((x - t.originX) / t.size) * (t.res - 1)));
      const fz = Math.max(0, Math.min(t.res - 1, ((z - t.originZ) / t.size) * (t.res - 1)));
      return t.heights[Math.round(fz) * t.res + Math.round(fx)];
    };
    for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
      const x = -R + (px + 0.5) / this.mapScale, z = -R + (py + 0.5) / this.mapScale;
      const h = hAt(x, z), hx = hAt(x + 4, z), hz = hAt(x, z + 4);
      const shade = Math.max(0, Math.min(1, 0.55 + (h - hx) * 0.09 + (h - hz) * 0.06));
      const hi = Math.max(0, Math.min(1, (h - 0) / 60));
      const out = Math.hypot(x, z) > w.radius ? 0.55 : 1;
      const i = (py * N + px) * 4;
      img.data[i] = (38 + hi * 40) * shade * out + 10;
      img.data[i + 1] = (40 + hi * 30) * shade * out + 10;
      img.data[i + 2] = (34 + hi * 26) * shade * out + 10;
      img.data[i + 3] = 235;
    }
    g.putImageData(img, 0, 0);
    const P = (x: number, z: number) => [(x + R) * this.mapScale, (z + R) * this.mapScale] as const;
    g.strokeStyle = 'rgba(70,95,110,0.9)';
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const wd of w.water ?? []) {
      g.lineWidth = Math.max(1.5, wd.width * this.mapScale);
      g.beginPath();
      wd.points.forEach((p, i) => { const [a, b] = P(p.x, p.z); if (i) g.lineTo(a, b); else g.moveTo(a, b); });
      g.stroke();
    }
    // estradas de terra e cercas dos campos
    g.strokeStyle = 'rgba(122,102,74,0.9)';
    g.lineWidth = Math.max(1.4, 6 * this.mapScale);
    for (const r of w.roads ?? []) {
      g.beginPath();
      r.forEach((p, i) => { const [a, b] = P(p.x, p.z); if (i) g.lineTo(a, b); else g.moveTo(a, b); });
      g.stroke();
    }
    g.strokeStyle = 'rgba(130,112,84,0.8)';
    g.lineWidth = 1;
    for (const e of w.enclosures ?? []) {
      if (e.hx < 10 || e.yaw !== 0 || w.statics.some((s) => s.tag === 'wall' && Math.abs(s.pos.x - e.x) < e.hx && Math.abs(s.pos.z - e.z) < e.hz)) continue;
      const [a, b] = P(e.x - e.hx, e.z - e.hz);
      g.strokeRect(a, b, e.hx * 2 * this.mapScale, e.hz * 2 * this.mapScale);
    }
    g.fillStyle = 'rgba(170,160,145,0.85)';
    for (const s of w.statics) {
      if (s.tag !== 'house' && s.tag !== 'wall' && s.tag !== 'keep' && s.tag !== 'church' && s.tag !== 'tower') continue;
      const [a, b] = P(s.pos.x, s.pos.z);
      const r = Math.max(1, Math.max(s.half.x, s.half.z) * this.mapScale);
      g.fillRect(a - r / 2, b - r / 2, r, r);
    }
    this.mapBg = c;
  }

  private set(key: string, el: HTMLElement, v: string, html = false) {
    if (this.last[key] === v) return;
    this.last[key] = v;
    if (html) el.innerHTML = v; else el.textContent = v;
  }

  /**
   * Todo quadro. me = quem a câmera segue (você ou o espectado); camYaw para a seta da zona.
   * hint = o que E faz (só o jogador vivo).
   */
  update(dt: number, sim: Sim, player: Knight | null, me: Knight | null, camYaw: number, hint: { label: string; useful: boolean } | null) {
    if (!this.shown) return;
    const br = sim.br!;
    const z = br.zone;
    // acabou com um vencedor: ele é o "1 de pé" mesmo que sangre até morrer depois do fim
    const alive = Math.max(sim.knights.filter((k) => !k.dead).length, br.over && br.winner >= 0 ? 1 : 0);
    this.set('alive', this.els['br-alive'], `${alive} de pé`);
    this.set('kills', this.els['br-kills'], `${br.kills[me?.id ?? -1] ?? 0} abate${(br.kills[me?.id ?? -1] ?? 0) === 1 ? '' : 's'}`);

    // muralha: tempo da etapa
    const last = ZONE_STAGES.length - 1;
    let zt: string;
    if (z.phase === 'closed') zt = 'O vale queima';
    else if (z.phase === 'wait') zt = z.stage === 0 && sim.time < 3 ? 'A muralha de fogo se ergue' : `A muralha avança em ${fmt(z.remaining)}`;
    else zt = z.stage === last ? `O fogo fecha o vale · ${fmt(z.remaining)}` : `A muralha avança · ${fmt(z.remaining)}`;
    // queimando: a linha de cima diz isso (taxa real da sim) e não mostra o cronômetro de quem está dentro
    const burning = !!me && !me.dead && !br.over && z.inside(me.pos.x, me.pos.z) < 0;
    if (burning) {
      const rate = z.dps * (1 + Math.min(1, -z.inside(me!.pos.x, me!.pos.z) / 40));
      zt = `Você está no fogo · −${rate.toFixed(1).replace('.', ',')}/s`;
    }
    this.set('zt', this.els['br-zone-t'], zt);
    this.els['br-zone'].classList.toggle('shrink', z.phase !== 'wait' || burning);
    this.els['br-vignette'].classList.toggle('on', burning);

    // direção para a próxima zona segura (se você está fora dela)
    if (me && !me.dead) {
      const target = z.phase === 'closed' ? z.cur : z.next;
      const dIn = z.inside(me.pos.x, me.pos.z, target);
      const dCur = z.inside(me.pos.x, me.pos.z);
      const dir = this.els['br-zone-dir'];
      if (dIn < 0 || dCur < 0) {
        dir.classList.remove('hidden');
        // a pé (correndo, ~3,5 m/s) dá tempo de entrar antes de o fogo chegar?
        const runT = -dIn / 3.5;
        const level = dCur < 0 ? 'burn'
          : z.phase === 'shrink' && (dCur < 35 || runT > z.remaining) ? 'warn'
            : z.phase === 'wait' && runT > z.remaining * 0.8 ? 'warn' : '';
        dir.classList.toggle('burn', level === 'burn');
        dir.classList.toggle('warn', level === 'warn');
        const ang = Math.atan2(target.x - me.pos.x, target.z - me.pos.z);
        const rel = zoneArrowAngle(camYaw, ang);
        this.els.dirArrow.style.transform = `rotate(${rel.toFixed(2)}rad)`;
        const m = (v: number) => `${Math.max(1, Math.ceil(v))} m`;
        this.set('dt', this.els.dirText, level === 'burn' ? `No fogo! Corra para a seta: ${m(-dCur)} para sair`
          : level === 'warn' ? (z.phase === 'shrink' ? `O fogo está a ${m(dCur)} · zona segura a ${m(-dIn)}` : `Corra: zona segura a ${m(-dIn)}`)
            : `Fora da próxima zona · ${m(-dIn)}`);
      } else dir.classList.add('hidden');
    } else this.els['br-zone-dir'].classList.add('hidden');

    // mapa: 20 vezes por segundo bastam (redesenhar o canvas todo quadro pesava no PC fraco)
    this.mapT -= dt;
    if (this.mapT <= 0 || me !== this.mapMe) { this.mapT = 0.05; this.mapMe = me; this.drawMap(sim, me); }

    // prompt de E (só o jogador vivo; com o painel de saque aberto, o painel mostra tudo)
    const pl = player && !player.dead ? player : null;
    if (pl) this.bandsLeft = pl.eq.bandages;
    if (hint && pl && !sim.br?.panel(pl)) {
      this.els['br-prompt'].classList.remove('hidden');
      this.els['br-prompt'].classList.toggle('dim', !hint.useful);
      this.set('prompt', this.els.promptText, hint.label);
    } else this.els['br-prompt'].classList.add('hidden');

    // cinto: 1/2 espadas, 3 adaga
    const belt = this.els['br-belt'];
    belt.classList.toggle('hidden', !pl);
    if (pl) {
      const e = pl.eq;
      const items = [e.swords[0], e.swords[1], e.dagger];
      const key = items.map((w) => (w ? `${w.type}${w.quality}` : '-')).join('|') + e.active;
      if (this.last.belt !== key) {
        this.last.belt = key;
        belt.querySelectorAll<HTMLElement>('[data-s]').forEach((d, i) => {
          d.querySelector('span')!.textContent = weaponLabel(items[i]);
          d.classList.toggle('on', e.active === i);
          d.classList.toggle('empty', !items[i]);
        });
      }
    }

    // espectador
    const spec = player?.dead && me && me !== player;
    this.els['br-spec'].classList.toggle('hidden', !spec);
    if (spec) this.set('spec', this.els['br-spec'], `Assistindo <b>${esc(me.name)}</b> · ${br.kills[me.id]} abate${br.kills[me.id] === 1 ? '' : 's'} <kbd>Espaço</kbd> próximo`, true);

    // canto: abates e coletas somem com o tempo
    for (const list of [this.feed, this.pickups]) {
      for (let i = list.length - 1; i >= 0; i--) {
        const f = list[i];
        f.t -= dt;
        if (f.t < 1) f.el.style.opacity = String(Math.max(0, f.t));
        if (f.t <= 0) { f.el.remove(); list.splice(i, 1); }
      }
    }
    if (this.announceT > 0) {
      this.announceT -= dt;
      this.els['br-announce'].style.opacity = String(Math.min(1, this.announceT / 0.8));
    }
  }

  private mapT = 0;
  private mapMe: Knight | null = null;
  private drawMap(sim: Sim, me: Knight | null) {
    const c = this.map, g = c.getContext('2d')!, N = c.width, s = this.mapScale, R = N / (2 * s);
    if (!this.mapBg) return;
    g.drawImage(this.mapBg, 0, 0);
    const P = (x: number, z: number) => [(x + R) * s, (z + R) * s] as const;
    const z = sim.br!.zone;
    // fora do fogo: escurece e avermelha
    g.save();
    g.beginPath();
    g.rect(0, 0, N, N);
    const [cx, cy] = P(z.cur.x, z.cur.z);
    g.arc(cx, cy, Math.max(0, z.cur.r * s), 0, Math.PI * 2, true);
    g.fillStyle = 'rgba(120,30,8,0.45)';
    g.fill('evenodd');
    g.restore();
    g.lineWidth = 2;
    g.strokeStyle = 'rgba(255,120,40,0.95)';
    g.beginPath(); g.arc(cx, cy, Math.max(0.5, z.cur.r * s), 0, Math.PI * 2); g.stroke();
    if (z.phase !== 'closed') {
      const [nx, ny] = P(z.next.x, z.next.z);
      g.lineWidth = 1.2;
      g.setLineDash([4, 3]);
      g.strokeStyle = 'rgba(235,230,215,0.85)';
      g.beginPath(); g.arc(nx, ny, Math.max(0.5, z.next.r * s), 0, Math.PI * 2); g.stroke();
      g.setLineDash([]);
    }
    // você (ou o espectado): seta pelo yaw
    if (me) {
      const [px, py] = P(me.pos.x, me.pos.z);
      g.save();
      g.translate(px, py);
      g.rotate(mapArrowAngle(me.yaw));
      g.fillStyle = me.dead ? '#777' : '#f2ead8';
      g.strokeStyle = '#000';
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, -6); g.lineTo(4, 4); g.lineTo(0, 2); g.lineTo(-4, 4); g.closePath();
      g.fill(); g.stroke();
      g.restore();
    }
    // cadáveres (cruzes pequenas): todos veem onde houve morte
    g.strokeStyle = 'rgba(170,30,25,0.9)';
    g.lineWidth = 1.3;
    for (const k of sim.knights) {
      if (!k.dead || k === me) continue;
      const [a, b] = P(k.pos.x, k.pos.z);
      g.beginPath(); g.moveTo(a - 2.5, b - 2.5); g.lineTo(a + 2.5, b + 2.5); g.moveTo(a + 2.5, b - 2.5); g.lineTo(a - 2.5, b + 2.5); g.stroke();
    }
  }

  onEvents(events: SimEvent[], sim: Sim, player: number) {
    if (!this.shown) return;
    for (const e of events) {
      if (e.type === 'death') this.pushFeed(killLine(sim, e), e.killer === player && player >= 0 ? 'mine' : e.knight === player ? 'me' : '');
      else if (e.type === 'announce') {
        this.els['br-announce'].textContent = e.text;
        this.els['br-announce'].style.opacity = '1';
        this.announceT = 3.6;
      } else if (e.type === 'pickup' && e.knight === player) {
        const el = document.createElement('div');
        el.textContent = `+ ${e.item}`;
        this.els['br-pick'].appendChild(el);
        this.pickups.push({ el, t: 3.5 });
        while (this.pickups.length > 6) this.pickups.shift()!.el.remove();
      } else if (e.type === 'invFail' && e.knight === player && !document.body.classList.contains('inv-on')) {
        // E num item do chão que não dá para pegar (sem arco, aljava cheia...): o painel não está aberto para avisar
        const el = document.createElement('div');
        el.className = 'no';
        el.textContent = `× ${invFailText(e.reason)}`;
        this.els['br-pick'].appendChild(el);
        this.pickups.push({ el, t: 2.5 });
        while (this.pickups.length > 6) this.pickups.shift()!.el.remove();
      }
    }
  }

  private pushFeed(text: string, cls: string) {
    const el = document.createElement('div');
    el.textContent = text;
    if (cls) el.className = cls;
    this.els['br-feed'].appendChild(el);
    this.feed.push({ el, t: 8 });
    while (this.feed.length > 6) this.feed.shift()!.el.remove();
  }

  /** Tela de resultado: colocação, abates, quem te matou e como, onde você acertou, tempo vivo. */
  showResult(sim: Sim, id: number) {
    const br = sim.br!;
    const pl = br.placements[id];
    const n = sim.knights.length;
    const r = this.els['br-result'];
    const won = br.winner === id;
    r.classList.toggle('won', won);
    r.querySelector('h1')!.textContent = won ? 'Último de pé' : `#${pl?.place ?? '?'} de ${n}`;
    let h2 = '';
    if (won) h2 = `O vale é seu. ${n - 1} cavaleiros ficaram para trás.`;
    else if (pl) {
      const killer = pl.killer >= 0 && pl.killer !== id ? sim.knights[pl.killer].name : null;
      h2 = killer ? `Morto por ${killer} — ${deathPhrase(pl.cause, pl.region)}` : `Você: ${deathPhrase(pl.cause, pl.region)}`;
    }
    r.querySelector('h2')!.textContent = h2;
    r.querySelector('h3')!.textContent = !won && br.winner >= 0 ? `${sim.knights[br.winner].name} foi o último de pé` : '';
    const me = sim.knights[id], tip = me.dead ? deathReminder(this.bandsLeft, me.bled) : '';
    const tipEl = r.querySelector('.end-tip') as HTMLElement;
    tipEl.textContent = tip;
    tipEl.classList.toggle('hidden', !tip);
    const t = pl?.time ?? sim.time;
    const hits = br.regionsHit[id] ?? {};
    const total = Object.values(hits).reduce((a, b) => a + b, 0);
    r.querySelector('.end-stats')!.innerHTML = `
      <div><b>${pl?.place ?? '?'}º</b><span>colocação</span></div>
      <div><b>${br.kills[id] ?? 0}</b><span>abates</span></div>
      <div><b>${fmt(t)}</b><span>tempo vivo</span></div>`;
    // regiões que você acertou (agrupadas por nome)
    const by: Record<string, number> = {};
    for (const [k, v] of Object.entries(hits)) by[REGION_NAME[k] ?? k] = (by[REGION_NAME[k] ?? k] ?? 0) + v;
    const top = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 5);
    this.els['br-regions'].innerHTML = total > 0
      ? `<span class="lbl">Onde você acertou</span>${top.map(([k, v]) => `<div><i style="width:${Math.round((v / top[0][1]) * 100)}%"></i><b>${k}</b><em>${Math.round(v)}</em></div>`).join('')}`
      : '<span class="lbl">Você não acertou ninguém</span>';
    (r.querySelector('[data-a=watch]') as HTMLElement).classList.toggle('hidden', br.over);
    r.classList.remove('hidden');
    this.resultShown = true;
    // o resto do HUD do vale (vivos, muralha, "Assistindo", mapa) sai de baixo da tela de resultado
    this.root.classList.add('result-on');
    document.body.classList.add('br-result-on');
  }

  hideResult() { this.els['br-result'].classList.add('hidden'); this.resultShown = false; this.root.classList.remove('result-on'); document.body.classList.remove('br-result-on'); }
}

/**
 * Seta do jogador no minimapa (x do mundo para a direita, z para baixo). A seta é desenhada apontando para cima (0, -1);
 * girar o canvas por θ a leva para (sin θ, -cos θ). A frente do cavaleiro é (sin yaw, cos yaw), então θ = π - yaw.
 * (Antes era -yaw: a seta apontava para trás.)
 */
export function mapArrowAngle(yaw: number): number { return Math.PI - yaw; }

/**
 * Seta da zona (CSS, girada no sentido horário a partir de "para cima" = frente da câmera). A frente da câmera é
 * (sin yaw, cos yaw) e a direita (-cos yaw, sin yaw); um alvo no rumo `ang` fica a -(ang - yaw) no sentido horário.
 */
export function zoneArrowAngle(camYaw: number, ang: number): number { return -(ang - camYaw); }
