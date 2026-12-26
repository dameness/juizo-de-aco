// Menu principal sombrio (DOM + CSS). O pátio com dois cavaleiros duelando na chuva fica ao fundo.
import { LOADOUTS } from '../sim/data.ts';
import { fillRange } from './hud.ts';
import { DIFFICULTIES, type Difficulty } from '../sim/ai/duelist.ts';
import { DIFFICULTY_ORDER, LOADOUT_INFO } from '../game/match.ts';
import { PRESETS, type PresetName } from '../render/presets.ts';
import type { WarnMode } from './hud.ts';
import { keysMode } from './keyhints.ts';
import { LESSONS, LESSONS_DONE_KEY, parseLessonsDone } from '../game/lessons.ts';
import { CHAMPIONS, TOURNEY_CHANCES, type TourneyState } from '../game/tourney.ts';
import { ladderHtml } from './tourneyui.ts';
import { classSheet } from './classsheet.ts';
import type { LobbyState } from '../net/client.ts';

export interface Settings { volume: number; sensitivity: number; invertY: boolean; loadout: string; foe: string; difficulty: Difficulty; warn: WarnMode; /** times: por lado ('4', '6', '8') */ teamSize: string;
  /** guarda: 'auto' segue o golpe sozinha; 'dir' o jogador escolhe o lado com o mouse. keys: painel de teclas à direita (ver KeysMode) */ guardMode: string; keys: string;
  /** cavalos soltos no mapa ('on'/'off') */ horses: string;
  /** dica de mira à distância: marca de antecipação do arco, besta e cajado ('on'/'off') */ lead: string;
  /** câmera: 'livre' (sobre o ombro: corpo segue a mira, Alt olha em volta), 'solta' (vira para onde anda) ou 'classica' */ camMode: string;
  /** online: nome, servidor (vazio = o desta página) e modo da sala */ netName: string; server: string; netMode: string }
const KEY = 'juizo.settings';
/** Página sem servidor de salas atrás (GitHub Pages, `npm run dev`) e o campo Servidor vazio: não adianta tentar. */
export function noRoomServerHere(server: string, host = typeof location === 'undefined' ? '' : location.host): boolean {
  return !server.trim() && (/\.github\.io$/i.test(host.split(':')[0]) || /:5173$/.test(host));
}

const DEFAULTS: Settings = { volume: 0.8, sensitivity: 1, invertY: false, loadout: 'duelist', foe: 'random', difficulty: 'escudeiro', warn: 'full', teamSize: '4', netName: '', server: '', netMode: 'duel', guardMode: 'auto', keys: 'auto', camMode: 'livre', horses: 'on', lead: 'on' };

export function loadSettings(): Settings {
  try {
    const s: Settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    s.keys = keysMode(s.keys);
    return s;
  } catch { return { ...DEFAULTS }; }
}
function saveSettings(s: Settings) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* modo privado */ } }

/** Tela de Controles em grupos: o primeiro vem aberto, os outros recolhidos. Cada linha é [tecla, o que faz]. */
export const CONTROLS: { title: string; rows: [string, string][] }[] = [
  { title: 'O básico', rows: [
    ['W A S D / Shift', 'andar (o corpo segue a mira: A/D de lado, S de costas; trota sem cansar, guardando anda a passo) / correr'],
    ['Mouse', 'gira a câmera; o corpo encara o centro da tela (câmera Solta: vira para onde anda e encara a câmera ao golpear)'],
    ['Botão esquerdo', 'cortar. A altura da câmera escolhe alto, meio ou baixo; A/D, o lado; segure para carregar. Clicado durante um golpe, emenda o combo'],
    ['Botão direito', 'guarda (vai sozinha para a linha do golpe). Logo antes do golpe chegar, apara; em cima da hora é perfeito'],
    ['R', 'estocada: a câmera mira rosto, garganta, peito ou virilha'],
    ['Espaço', 'cambalhota; de perto, escala obstáculo de até 2 m (cerca ou mureta fina, pula)'],
    ['Tab / botão do meio', 'travar no alvo do centro (modo duelo); sem ninguém perto, vira para trás. Arco, besta e cajado: segue o inimigo (até 60 m), o mouse ajusta a mira; de novo solta'],
    ['B', 'enfaixar: parado, estanca o sangue (Q ou Espaço interrompe)'],
    ['Esc', 'pausa'],
  ] },
  { title: 'Combate avançado', rows: [
    ['Q', 'chute (quebra a guarda)'],
    ['C', 'agarrar (vence a guarda; golpear vence o agarrão). Segurando: esquerdo derruba, direito desarma, R pomo no rosto, Q empurra. Agarrado: golpe, guarda ou Espaço sem parar para se soltar'],
    ['E', 'executar o caído ou atordoado'],
    ['Botão esquerdo / R depois do aparo', 'contra-golpe: rápido e mais forte, com o outro aberto'],
    ['Shift + esquerdo / R', 'investida: correndo, passo longo e mais força (gasta mais fôlego)'],
    ['Espaço e logo esquerdo / R', 'golpe saindo do rolamento, mais rápido'],
    ['S + esquerdo', 'recuo com corte: rola para trás e corta saindo do rolamento'],
    ['F (segure)', 'empunhadura das espadas, meio segundo: normal → meia-espada → mordschlag (pela lâmina: guarda e pomo martelam). A de uma mão pula a meia-espada'],
    ['T', 'lança: segure para mirar, solte para arremessar (passe por cima para recolher). Com escudo: golpe de escudo, empurra, desequilibra e quebra a guarda'],
    ['R com lança', 'varre com a ponta; o clique estoca (a 3ª seguida vai longe)'],
    ['Machado e maça', 'na sequência, o machado desce de cima no 3º golpe e a maça a cada 2º, mais pesados'],
    ['1 2 3 / G', 'trocar de arma (3 é a adaga) / largar a arma da mão'],
    ['Mouse travado', '↑ ↓ altura do golpe; puxão rápido ← → troca de alvo'],
    ['Guarda direcional (opção)', 'alvo travado: puxe o mouse ↑ ← → e a guarda e o corte ficam desse lado (sem alvo, automática)'],
  ] },
  { title: 'Arco, besta e cajado', rows: [
    ['Arco', 'segure o esquerdo para tensionar, solte para atirar (a flecha cai com a distância); direito desiste; 3 saca a adaga'],
    ['Besta', 'descarregada, o clique recarrega (2,6 s); armada, segure para erguer e solte para disparar. O virote fura a placa'],
    ['Cajado', 'segure o esquerdo para concentrar a brasa, solte para lançar; R é a repulsão (empurra quem está na frente). Gasta essência, que volta sozinha; sem ela, é um bordão'],
  ] },
  { title: 'A cavalo', rows: [
    ['E perto do cavalo', 'montar; de novo desmonta (só devagar)'],
    ['W A S D montado', 'leva o cavalo (trote) para onde a câmera aponta'],
    ['Shift montado', 'galopa (gasta o fôlego do cavalo): atropela e o golpe sai com a força do galope'],
    ['Espaço montado', 'empina e pisoteia'],
  ] },
  { title: 'Battle royale', rows: [
    ['E', 'abrir baú ou revistar corpo (abre o painel de saque) e pegar o que está no chão'],
    ['I', 'inventário (o que você veste, a bolsa e o chão ao alcance). Arraste entre as colunas; duplo clique ou botão direito pega, veste ou guarda; arraste para a esquerda para largar. E, I, Tab ou Esc fecham'],
    ['H', 'beber o elixir de ervas (1,3 s andando devagar): fôlego cheio, um pouco de vida aos poucos e 20 s de vigor (fôlego volta mais rápido). Um golpe interrompe sem gastar o frasco'],
  ] },
  { title: 'Câmera e tela', rows: [
    ['Alt (segurar)', 'olhar em volta sem virar o corpo'],
    ['V', 'trocar o ombro da câmera'],
    ['Roda do mouse', 'aproxima e afasta a câmera'],
    ['F3', 'medidor de desempenho'],
  ] },
];

/** Os grupos em <details>: só o primeiro aberto. */
function controlsHtml(): string {
  return CONTROLS.map((g, i) => `<details class="ctl"${i ? '' : ' open'}><summary>${g.title}</summary><table>${g.rows.map(([k, v]) => `<tr><td><kbd>${k}</kbd></td><td>${v}</td></tr>`).join('')}</table></details>`).join('');
}

const SHEET_LINES = [['protection', 'Proteção'], ['reach', 'Alcance'], ['agility', 'Agilidade'], ['power', 'Força']] as const;
/** Duelos terminados (salvo no navegador), para o "Comece aqui". */
export const DUELS_DONE_KEY = 'juizo.duels';
/** "Comece aqui" (selo no Treino e linha no Duelo): nenhuma lição concluída e menos de 3 duelos terminados. */
export const showStartHint = (lessonsDone: number, duelsDone: number) => lessonsDone === 0 && duelsDone < 3;
/** Painéis em que a classe escolhida vale (a prévia aparece só neles). */
const PREVIEW_PANELS = new Set(['duel', 'tourney', 'team', 'online', 'training']);

/**
 * Câmera da prévia da classe: o cavaleiro (≈1,9 m com o elmo) de pé entre o pé da ficha (`cardBottom`, fração da altura
 * da tela) e o pé da tela. Devolve a distância da câmera e a altura do ponto olhado acima do chão. `fov` vertical em graus.
 */
export function previewFrame(cardBottom: number, fov: number): { dist: number; lookY: number } {
  const H = 1.9, feet = 0.96;
  const top = Math.min(0.7, Math.max(0.3, (Number.isFinite(cardBottom) ? cardBottom : 0.44) + 0.03));
  const view = H / (feet - top); // altura do mundo que cabe na tela, na distância do cavaleiro
  const dist = Math.min(6.5, Math.max(3, view / (2 * Math.tan((fov * Math.PI) / 360))));
  const v = dist * 2 * Math.tan((fov * Math.PI) / 360);
  return { dist, lookY: (0.5 - feet) * -v };
}

declare const __BUILD_DATE__: string | undefined;
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
/** Rodapé do menu: a data da compilação ("versão de 19 dez 2026"); no `npm run dev`, "em desenvolvimento". */
export function buildLabel(iso?: string): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  return m ? `versão de ${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : 'em desenvolvimento';
}

export class Menu {
  readonly root: HTMLDivElement;
  settings: Settings;
  /** `mounted`: duelo/treino a cavalo na liça */
  onDuel: (s: Settings, mounted?: boolean) => void = () => {};
  onTraining: (s: Settings, mounted?: boolean) => void = () => {};
  onLesson: (id: string) => void = () => {};
  onBr: (s: Settings) => void = () => {};
  onTeam: (s: Settings) => void = () => {};
  /** torneio: `fresh` começa outro (com a armadura escolhida); senão continua o salvo */
  onTourney: (fresh: boolean) => void = () => {};
  onNetCreate: (s: Settings) => void = () => {};
  onNetJoin: (s: Settings, code: string) => void = () => {};
  onNetStart: () => void = () => {};
  onNetTeam: () => void = () => {};
  onNetLeave: () => void = () => {};
  onNetReady: (on: boolean) => void = () => {};
  onNetLoadout: (loadout: string) => void = () => {};
  /** aviso do saguão que fica alguns segundos mesmo com o saguão chegando de novo */
  private sticky = '';
  private stickyUntil = 0;
  /** saguão mostrado agora (null = fora de sala) */
  private lobbyState: LobbyState | null = null;
  onPreset: (p: PresetName) => void = () => {};
  onSettings: (s: Settings) => void = () => {};
  private presetName: PresetName;

  constructor(preset: PresetName) {
    this.settings = loadSettings();
    this.presetName = preset;
    const r = document.createElement('div');
    r.id = 'menu';
    r.className = 'hidden';
    const lo = Object.keys(LOADOUTS).filter((k) => LOADOUT_INFO[k]);
    const card = (group: string, k: string, name: string, desc: string) =>
      `<button class="card" data-g="${group}" data-v="${k}"><b>${name}</b><span>${desc}</span></button>`;
    // dificuldade no pé do painel, junto do botão de começar (no meio das cartas ficava fora da vista)
    const diffRow = (label: string) => `<div class="diff-row">${DIFFICULTY_ORDER.map((d) => card('difficulty', d, DIFFICULTIES[d].name, '')).join('')}<p class="diff-desc" data-label="${label}"></p></div>`;
    r.innerHTML = `
      <div class="menu-side">
        <h1 class="title">Juízo<br>de Aço</h1>
        <p class="tag">Só um sai do pátio andando.</p>
        <nav class="main">
          <button data-p="duel">Duelo</button>
          <button data-p="tourney">Torneio</button>
          <button data-p="training">Treino<em class="start-badge hidden">Comece aqui</em></button>
          <button data-p="br">Battle royale</button>
          <button data-p="team">Batalha em times</button>
          <button data-p="online">Online</button>
          <button data-p="options" class="nav-sep">Opções</button>
          <button data-p="controls">Controles</button>
        </nav>
        <section class="panel" data-panel="duel">
          <p class="first-time hidden">Primeira vez? Faça a lição 1 antes. <button class="go quiet" data-a="firstlesson">Abrir a lição 1</button></p>
          <h3>Sua armadura e arma</h3>
          <div class="cards grid">${lo.map((k) => card('loadout', k, LOADOUT_INFO[k].name, LOADOUT_INFO[k].desc)).join('')}</div>
          <h3>O adversário</h3>
          <div class="cards grid compact">${card('foe', 'random', 'Qualquer um', 'a sorte escolhe')}${lo.map((k) => card('foe', k, LOADOUT_INFO[k].name, '')).join('')}</div>
          <h3>A cavalo · a liça</h3>
          <p>Os dois montados num campo cercado e largo: galope, investida, atropelo. Mesmo adversário e dificuldade.</p>
          <div class="row-go stick-go">${diffRow('Dificuldade')}<button class="go" data-a="fight">Lutar</button><button class="go quiet" data-a="horsefight">A cavalo</button></div>
        </section>
        <section class="panel" data-panel="tourney">
          <h3>Torneio · o pátio</h3>
          <p>${CHAMPIONS.length} campeões, um de cada vez, do moço ao Juiz de Aço. A vida volta inteira a cada luta.
          Perder repete a mesma luta ${TOURNEY_CHANCES} vezes no torneio inteiro; na derrota seguinte, acabou.</p>
          <ol class="ladder"></ol>
          <p class="t-status"></p>
          <div class="t-gear">
            <h3>Sua armadura e arma (para o torneio todo)</h3>
            <div class="cards grid">${lo.map((k) => card('loadout', k, LOADOUT_INFO[k].name, LOADOUT_INFO[k].desc)).join('')}</div>
          </div>
          <div class="row-go stick-go"><button class="go" data-a="tcont">Continuar</button><button class="go" data-a="tnew">Começar</button></div>
        </section>
        <section class="panel" data-panel="br">
          <h3>Battle royale · o vale</h3>
          <p>Dezesseis cavaleiros entram pela borda do vale só de gibão e adaga. Saqueie casas, carroças, acampamentos, o castelo — e os mortos.
          A muralha de fogo fecha o vale até a torre. Só um sai andando.</p>
          <h3>Dificuldade dos outros</h3>
          <div class="cards">${DIFFICULTY_ORDER.map((d) => card('difficulty', d, DIFFICULTIES[d].name, '')).join('')}</div>
          <p class="hint"><kbd>E</kbd> abrir baú / revistar corpo · <kbd>I</kbd> inventário (arraste os itens) · <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> trocar de arma · <kbd>G</kbd> largar · <kbd>B</kbd> enfaixar · <kbd>H</kbd> beber o elixir · morto, <kbd>Espaço</kbd> troca quem você assiste</p>
          <div class="row-go stick-go"><button class="go" data-a="br">Entrar no vale</button></div>
        </section>
        <section class="panel" data-panel="team">
          <h3>Batalha em times · a esplanada do castelo</h3>
          <p>Duas linhas frente a frente ao sul das ruínas. Você é vermelho, com a sua armadura; os outros vêm armados como a sorte quiser.
          Aliados não se ferem. Morto, você assiste o resto da batalha.</p>
          <h3>Tamanho</h3>
          <div class="cards grid compact">${['4', '6', '8'].map((n) => card('teamSize', n, `${n} contra ${n}`, '')).join('')}</div>
          <h3>Sua armadura e arma</h3>
          <div class="cards grid compact">${lo.map((k) => card('loadout', k, LOADOUT_INFO[k].name, '')).join('')}</div>
          <p class="hint"><kbd>Tab</kbd> trava só em inimigos · losango vermelho sobre os aliados · morto, <kbd>Espaço</kbd> troca quem você assiste</p>
          <div class="row-go stick-go">${diffRow('Dificuldade de todos')}<button class="go" data-a="team">Para a batalha</button></div>
        </section>
        <section class="panel" data-panel="online">
          <h3>Online · salas por código</h3>
          <p>Quem hospeda liga o servidor do jogo no próprio PC e passa o endereço aos outros, que abrem esse endereço no navegador.
          Quem cria a sala recebe um código de quatro letras. As vagas que faltarem ficam com bots.</p>
          <p class="n-pages hidden">Esta página não tem servidor de salas. Abra o jogo pelo endereço que quem hospeda passou
          (ex.: http://192.168.0.10:8787) ou cole no campo Servidor o endereço https que ele passou.</p>
          <p class="n-status hidden" role="status"></p>
          <div class="n-form">
            <label class="row">Seu nome <input type="text" maxlength="20" data-s="netName" placeholder="Cavaleiro"></label>
            <label class="row">Servidor <input type="text" maxlength="80" data-s="server" placeholder="este endereço"></label>
            <h3>Entrar numa sala</h3>
            <div class="row-go n-join"><input type="text" class="n-code" maxlength="4" placeholder="CÓDIGO" autocomplete="off"><button class="go" data-a="njoin">Entrar</button></div>
            <h3>Criar uma sala</h3>
            <div class="cards">${card('netMode', 'duel', 'Duelo', 'um contra um')}${card('netMode', 'team', 'Times', 'vermelhos contra azuis')}${card('netMode', 'br', 'Battle royale', 'dezesseis no vale')}</div>
            <div class="cards grid compact n-size">${['4', '6', '8'].map((n) => card('teamSize', n, `${n} contra ${n}`, '')).join('')}</div>
            <div class="cards n-horses">${card('horses', 'on', 'Com cavalos', 'soltos no mapa')}${card('horses', 'off', 'Sem cavalos', 'só a pé')}</div>
            <h3>Dificuldade dos bots</h3>
            <div class="cards">${DIFFICULTY_ORDER.map((d) => card('difficulty', d, DIFFICULTIES[d].name, '')).join('')}</div>
            <h3>Sua armadura e arma</h3>
            <div class="cards grid compact">${lo.map((k) => card('loadout', k, LOADOUT_INFO[k].name, '')).join('')}</div>
            <div class="row-go"><button class="go" data-a="ncreate">Criar sala</button></div>
          </div>
          <div class="n-lobby hidden">
            <h3>Sala <b class="n-room"></b> <button class="go quiet n-copy" data-a="ncopy" title="Copia o código para mandar aos amigos">Copiar código</button></h3>
            <p class="n-mode"></p>
            <ol class="n-players"></ol>
            <h3>Sua armadura e arma</h3>
            <div class="cards grid compact n-classes">${lo.map((k) => card('loadout', k, LOADOUT_INFO[k].name, '')).join('')}</div>
            <div class="row-go stick-go"><button class="go" data-a="nstart">Começar</button><button class="go quiet" data-a="nready">Estou pronto</button><button class="go quiet" data-a="nteam">Trocar de time</button><button class="go quiet" data-a="nleave">Sair da sala</button></div>
          </div>
        </section>
        <section class="panel" data-panel="training">
          <h3>Treino guiado</h3>
          <p>Lições curtas contra um boneco que segue um roteiro. Os golpes não matam aqui (a vida nunca cai de 1) e o sangramento é limitado, mas dá para aprender a enfaixar; cada lição mostra o objetivo e o que deu errado.</p>
          <div class="lessons">${LESSONS.map((l, i) => `<button class="card" data-a="lesson" data-l="${l.id}"><b>${i + 1}. ${l.title}<i class="ls-ok" title="concluída">✓</i></b><span>${l.keys}</span></button>`).join('')}</div>
          <p class="hint ls-count"></p>
          <h3>Campo livre</h3>
          <p>Chão de terra, caixas e um boneco que só se defende. Bom para treinar à vontade.</p>
          <button class="go" data-a="train">Entrar</button>
          <h3>Liça a cavalo</h3>
          <p>Campo grande e cercado, você montado e um boneco a cavalo, parado, para treinar a investida e o golpe a galope.
          Vai com a sua classe se ela luta a cavalo; arco, besta, cajado e adaga vão de Duelista (espada longa).</p>
          <button class="go" data-a="horsetrain">Entrar na liça</button>
        </section>
        <section class="panel" data-panel="options">
          <h3>Gráficos</h3>
          <div class="cards five">${(Object.keys(PRESETS) as PresetName[]).map((p) => card('preset', p, PRESETS[p].label, '')).join('')}</div>
          <p class="hint">Mínimo é o padrão, para PC fraco: luz e materiais completos, com a imagem menor e menos grama. Do Baixo para cima fica mais nítido, com mais detalhe ao longe, e mais pesado. A escolha fica salva; se o jogo ficar abaixo de ~50 quadros mesmo com a resolução no mínimo, desce sozinho e avisa (a sua escolha salva não muda).</p>
          <h3>Som e mouse</h3>
          <label class="row">Volume <input type="range" min="0" max="1" step="0.05" data-s="volume"> <output class="vol-v"></output></label>
          <label class="row">Sensibilidade do mouse <input type="range" min="0.3" max="2.5" step="0.05" data-s="sensitivity"> <output class="sens-v"></output></label>
          <label class="row"><input type="checkbox" data-s="invertY"> Inverter o eixo vertical</label>
          <h3>Aviso de golpe</h3>
          <div class="cards">${card('warn', 'full', 'Completo', 'de onde vem e o anel do tempo do aparo')}${card('warn', 'dir', 'Só a direção', 'a seta, sem o anel')}${card('warn', 'off', 'Desligado', 'só os olhos')}</div>
          <h3>Câmera</h3>
          <div class="cards">${card('camMode', 'livre', 'Livre (sobre o ombro)', 'o corpo segue a mira, WASD anda de lado e de costas; Alt olha em volta')}${card('camMode', 'solta', 'Solta', 'o cavaleiro vira para onde anda e encara a câmera ao golpear')}${card('camMode', 'classica', 'Clássica', 'o cavaleiro sempre encara a câmera')}</div>
          <h3>Guarda</h3>
          <div class="cards">${card('guardMode', 'auto', 'Automática', 'vai sozinha para a linha do golpe que vem')}${card('guardMode', 'dir', 'Direcional', 'travado no alvo, o mouse escolhe cima, esquerda ou direita')}</div>
          <h3>Dica de mira à distância</h3>
          <div class="cards">${card('lead', 'on', 'Ligada', 'arco, besta e cajado: um losango mostra onde mirar em quem anda')}${card('lead', 'off', 'Desligada', 'antecipar no olho')}</div>
          <h3>Painel de teclas</h3>
          <div class="cards">${card('keys', 'auto', 'Automático', 'só o essencial até você concluir o treino, depois completo')}${card('keys', 'full', 'Completo', 'à direita, tudo o que dá para fazer agora')}${card('keys', 'off', 'Desligado', 'tela limpa')}</div>
          <h3>Cavalos</h3>
          <div class="cards">${card('horses', 'on', 'Com cavalos', 'soltos no mapa: E monta, Shift galopa, Espaço empina')}${card('horses', 'off', 'Sem cavalos', 'só a pé')}</div>
        </section>
        <section class="panel" data-panel="controls">
          <h3>Controles</h3>
          ${controlsHtml()}
        </section>
        <div class="menu-foot">câmera livre · ${buildLabel(typeof __BUILD_DATE__ === 'string' ? __BUILD_DATE__ : undefined)} · F3 mostra o desempenho</div>
      </div>
      <aside class="preview hidden">
        <div class="pv-kicker">Sua classe</div>
        <h2 class="pv-name"></h2>
        <p class="pv-desc"></p>
        <div class="pv-stats">${SHEET_LINES.map(([k, l]) => `<div class="pv-row" data-k="${k}"><span>${l}</span><em class="pv-val"></em><i class="pv-pips">${'<b></b>'.repeat(5)}</i></div>`).join('')}</div>
        <p class="pv-tip"></p>
        <span class="pv-load">o cavaleiro vem vindo…</span>
      </aside>`;
    document.getElementById('ui')!.appendChild(r);
    this.root = r;
    r.addEventListener('click', (e) => this.click(e));
    // Enter no código entra na sala (antes só o botão)
    r.querySelector('.n-code')?.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (ke.key !== 'Enter') return;
      ke.preventDefault();
      (r.querySelector('[data-a="njoin"]') as HTMLButtonElement | null)?.click();
    });
    r.addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      const k = t.dataset.s as keyof Settings | undefined;
      if (!k) return;
      if (k === 'invertY') this.settings.invertY = t.checked;
      else if (k === 'volume' || k === 'sensitivity') { this.settings[k] = Number(t.value); this.refresh(); }
      else if (k === 'netName' || k === 'server') { this.settings[k] = t.value.trim(); this.pagesNote(); }
      saveSettings(this.settings);
      this.onSettings(this.settings);
    });
    this.refresh();
    this.showLessons();
    this.showStart();
    this.open('duel');
  }

  /** Lições concluídas (salvas no navegador): marcadas com ✓ na lista do Treino. */
  private readonly lessonsDone = parseLessonsDone((() => { try { return localStorage.getItem(LESSONS_DONE_KEY); } catch { return null; } })());

  /** Uma lição foi concluída: salva e marca na lista (chamar de novo para a mesma não faz nada). */
  lessonDone(id: string) {
    if (this.lessonsDone.has(id) || !LESSONS.some((l) => l.id === id)) return;
    this.lessonsDone.add(id);
    try { localStorage.setItem(LESSONS_DONE_KEY, JSON.stringify([...this.lessonsDone])); } catch { /* modo privado */ }
    this.showLessons();
    this.showStart();
  }

  private duelsDone = (() => { try { return Number(localStorage.getItem(DUELS_DONE_KEY)) || 0; } catch { return 0; } })();

  /** Um duelo chegou ao fim (vencido ou perdido): conta para o "Comece aqui". */
  duelDone() {
    this.duelsDone++;
    try { localStorage.setItem(DUELS_DONE_KEY, String(this.duelsDone)); } catch { /* modo privado */ }
    this.showStart();
  }

  private showStart() {
    const on = showStartHint(this.lessonsDone.size, this.duelsDone);
    for (const el of this.root.querySelectorAll('.start-badge, .first-time')) el.classList.toggle('hidden', !on);
  }

  /** Todas as lições concluídas (o painel de teclas em Automático passa a completo). */
  get trained() { return this.lessonsDone.size >= LESSONS.length; }

  private showLessons() {
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-a="lesson"]')) b.classList.toggle('done', this.lessonsDone.has(b.dataset.l!));
    const n = this.lessonsDone.size;
    (this.root.querySelector('.ls-count') as HTMLElement).textContent = n ? `${n} de ${LESSONS.length} lições concluídas.` : '';
  }

  private click(e: MouseEvent) {
    const b = (e.target as HTMLElement).closest('button');
    if (!b || b.disabled) return;
    if (b.dataset.p) { this.open(b.dataset.p); return; }
    const g = b.dataset.g;
    if (g === 'preset') { this.presetName = b.dataset.v as PresetName; this.onPreset(this.presetName); this.refresh(); return; }
    if (g) {
      (this.settings as unknown as Record<string, string>)[g] = b.dataset.v!; saveSettings(this.settings); this.refresh(); this.onSettings(this.settings);
      // no saguão a classe vai para a sala (os outros veem; a próxima partida sai com ela)
      if (g === 'loadout' && this.lobbyState && b.closest('.n-lobby')) this.onNetLoadout(b.dataset.v!);
      return;
    }
    if (b.dataset.a === 'fight') this.onDuel(this.settings);
    if (b.dataset.a === 'train') this.onTraining(this.settings);
    if (b.dataset.a === 'horsefight') this.onDuel(this.settings, true);
    if (b.dataset.a === 'horsetrain') this.onTraining(this.settings, true);
    if (b.dataset.a === 'lesson') this.onLesson(b.dataset.l!);
    if (b.dataset.a === 'firstlesson') this.onLesson(LESSONS[0].id);
    if (b.dataset.a === 'br') this.onBr(this.settings);
    if (b.dataset.a === 'team') this.onTeam(this.settings);
    if (b.dataset.a === 'tcont') this.onTourney(false);
    if (b.dataset.a === 'tnew') this.onTourney(true);
    if (b.dataset.a === 'ncreate') this.onNetCreate(this.settings);
    if (b.dataset.a === 'njoin') this.onNetJoin(this.settings, (this.root.querySelector('.n-code') as HTMLInputElement).value.trim().toUpperCase());
    if (b.dataset.a === 'nstart') this.onNetStart();
    if (b.dataset.a === 'nteam') this.onNetTeam();
    if (b.dataset.a === 'nleave') this.onNetLeave();
    if (b.dataset.a === 'nready') { const l = this.lobbyState; this.onNetReady(!l?.players[l.you]?.ready); }
    if (b.dataset.a === 'ncopy') this.copyCode();
  }

  /** Aviso de página sem servidor de salas (some ao preencher o campo Servidor ou dentro de uma sala). */
  private pagesNote() {
    this.root.querySelector('[data-panel="online"] .n-pages')?.classList.toggle('hidden', !!this.lobbyState || !noRoomServerHere(this.settings.server));
  }

  /** Copia o código da sala (área de transferência; sem ela, deixa o código selecionado para Ctrl+C). */
  private copyCode() {
    const code = this.lobbyState?.code;
    if (!code) return;
    const say = (t: string) => { this.sticky = t; this.stickyUntil = performance.now() + 6000; this.netStatus(t); };
    const done = () => say(`Código ${code} copiado: mande aos amigos (eles abrem o mesmo endereço e entram com ele).`);
    const select = () => {
      const el = this.root.querySelector('[data-panel="online"] .n-room');
      const sel = getSelection();
      if (el && sel) { const r = document.createRange(); r.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(r); }
      say(`Não deu para copiar sozinho: o código ${code} ficou selecionado (Ctrl+C).`);
    };
    // a área de transferência só existe em https ou localhost (na LAN, por http://192.168..., não)
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(code).then(done, select); else select();
  }

  /** Saguão do online (null = fora de sala) e a linha de estado (erros, "conectando..."). */
  setLobby(l: LobbyState | null, status = '') {
    const q = <T extends HTMLElement>(sel: string) => this.root.querySelector(`[data-panel="online"] ${sel}`) as T;
    const was = this.lobbyState;
    this.lobbyState = l;
    q('.n-form').classList.toggle('hidden', !!l);
    q('.n-lobby').classList.toggle('hidden', !l);
    this.pagesNote();
    // o anfitrião saiu e você ficou no lugar dele: avisa (senão o botão Começar só aparece do nada)
    if (l && was && was.code === l.code && !was.players[was.you]?.host && l.players[l.you]?.host && !status) status = 'O anfitrião saiu: agora você começa a partida.';
    // o saguão chega de novo sozinho (ping mudou, alguém marcou pronto): um aviso recente (código copiado) fica
    if (!status && l && was?.code === l.code && performance.now() < this.stickyUntil) status = this.sticky;
    this.netStatus(status);
    if (!l) return;
    const me = l.players[l.you];
    const modes: Record<string, string> = { duel: 'Duelo', team: `Times, ${l.cfg.teamSize} contra ${l.cfg.teamSize}`, br: `Battle royale, ${l.cfg.count} no vale` };
    modes[l.cfg.mode] += l.cfg.horses ? ' · com cavalos' : ' · sem cavalos';
    const cap = l.cfg.mode === 'duel' ? 2 : l.cfg.mode === 'team' ? l.cfg.teamSize * 2 : l.cfg.count;
    q('.n-room').textContent = l.code;
    q('.n-mode').textContent = `${modes[l.cfg.mode]} · bots ${DIFFICULTIES[l.cfg.difficulty]?.name ?? ''} · ${l.players.length} de ${cap} (o resto, bots)`;
    const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    q('.n-players').innerHTML = l.players.map((p) => `<li class="${p.seat === l.you ? 'me' : ''}${p.ready ? ' ready' : ''}">`
      + `<span class="n-ok" title="${p.host ? 'começa a partida' : p.ready ? 'pronto' : 'ainda não marcou pronto'}">${p.host ? '' : p.ready ? '✓' : '·'}</span> ${esc(p.name)} · ${LOADOUT_INFO[p.loadout]?.name ?? p.loadout}`
      + `${l.cfg.mode === 'team' ? ` · <i class="team t${p.team}">${p.team ? 'azul' : 'vermelho'}</i>` : ''}${p.host ? ' · anfitrião' : ''}`
      + `${!p.online ? ' · caiu' : p.ping >= 0 ? ` · <i class="ping${p.ping > 150 ? ' slow' : ''}">${p.ping} ms</i>` : ''}</li>`).join('');
    const others = l.players.filter((p) => p.online && p.seat !== l.you), ready = others.filter((p) => p.ready).length;
    const start = q<HTMLButtonElement>('[data-a="nstart"]');
    start.classList.toggle('hidden', !me?.host);
    start.textContent = others.length && ready < others.length ? `Começar (${ready} de ${others.length} prontos)` : 'Começar';
    // o anfitrião é quem começa: o "pronto" é dos outros (para ele saber que pode)
    const rb = q<HTMLButtonElement>('[data-a="nready"]');
    rb.classList.toggle('hidden', !!me?.host || l.running);
    rb.textContent = me?.ready ? 'Não estou pronto' : 'Estou pronto';
    rb.classList.toggle('on', !!me?.ready);
    q('[data-a="nteam"]').classList.toggle('hidden', l.cfg.mode !== 'team');
    if (!me?.host) this.netStatus(status || (me?.ready ? 'Pronto: esperando o anfitrião começar.' : 'Marque Estou pronto quando escolher a classe; o anfitrião começa.'));
  }

  /** Linha de estado do online: fica presa embaixo do painel (visível mesmo rolado) e quebra a linha se for longa. */
  private netStatus(text: string) {
    const el = this.root.querySelector('[data-panel="online"] .n-status') as HTMLElement;
    el.textContent = text;
    el.classList.toggle('hidden', !text);
  }

  /** A prévia da classe está na tela (o fundo do menu enquadra o cavaleiro escolhido). */
  previewOn = false;
  /** Pé da ficha da classe como fração da altura da janela (para a câmera deixar o cavaleiro abaixo dela). */
  previewBottom(): number {
    const pv = this.root.querySelector('.preview') as HTMLElement | null;
    if (!pv || !this.previewOn) return 0.44;
    return pv.getBoundingClientRect().bottom / Math.max(1, innerHeight);
  }
  previewLoading(v: boolean) { this.root.querySelector('.preview')?.classList.toggle('loading', v); }

  open(panel: string) {
    this.previewOn = PREVIEW_PANELS.has(panel);
    this.root.querySelector('.preview')?.classList.toggle('hidden', !this.previewOn);
    this.root.classList.toggle('with-preview', this.previewOn);
    for (const p of this.root.querySelectorAll<HTMLElement>('.panel')) p.classList.toggle('on', p.dataset.panel === panel);
    for (const b of this.root.querySelectorAll<HTMLElement>('nav button')) b.classList.toggle('on', b.dataset.p === panel);
  }

  private refresh() {
    const s = this.settings as unknown as Record<string, string>;
    this.pagesNote();
    this.root.querySelector('.n-size')?.classList.toggle('hidden', this.settings.netMode !== 'team');
    for (const c of this.root.querySelectorAll<HTMLElement>('.card')) {
      const g = c.dataset.g;
      if (!g) continue;
      c.classList.toggle('on', g === 'preset' ? c.dataset.v === this.presetName : s[g] === c.dataset.v);
    }
    for (const i of this.root.querySelectorAll<HTMLInputElement>('input[data-s]')) {
      const k = i.dataset.s as keyof Settings;
      if (i.type === 'checkbox') i.checked = !!this.settings[k];
      else i.value = String(this.settings[k]);
      if (i.type === 'range') fillRange(i);
    }
    const diff = DIFFICULTIES[this.settings.difficulty];
    for (const d of this.root.querySelectorAll<HTMLElement>('.diff-desc')) d.textContent = `${d.dataset.label}: ${diff?.desc ?? ''}`;
    // no Escudeiro a sorte não sorteia quem atira de longe
    const any = this.root.querySelector('[data-g="foe"][data-v="random"] span');
    if (any) any.textContent = this.settings.difficulty === 'escudeiro' ? 'a sorte escolhe, sem arco nem besta' : 'a sorte escolhe';
    const lo = this.settings.loadout, info = LOADOUT_INFO[lo];
    const pv = this.root.querySelector('.preview');
    if (pv && info) {
      const sh = classSheet(lo);
      (pv.querySelector('.pv-name') as HTMLElement).textContent = info.name;
      (pv.querySelector('.pv-desc') as HTMLElement).textContent = info.desc;
      (pv.querySelector('.pv-tip') as HTMLElement).textContent = sh.tip;
      for (const r of pv.querySelectorAll<HTMLElement>('.pv-row')) {
        const line = sh[r.dataset.k as (typeof SHEET_LINES)[number][0]];
        r.title = line.help;
        (r.querySelector('.pv-val') as HTMLElement).textContent = line.text;
        r.querySelectorAll('b').forEach((b, k) => b.classList.toggle('on', k < line.pips));
      }
    }
    const sv = this.root.querySelector('.sens-v');
    if (sv) sv.textContent = `${Math.round(this.settings.sensitivity * 100)}%`;
    const vv = this.root.querySelector('.vol-v');
    if (vv) vv.textContent = `${Math.round(this.settings.volume * 100)}%`;
  }

  /** Sensibilidade vinda de fora (pausa): salva e avisa como o controle do menu. */
  setVolume(v: number) {
    this.settings.volume = Math.max(0, Math.min(1, v));
    saveSettings(this.settings);
    this.refresh();
    this.onSettings(this.settings);
  }

  setSensitivity(v: number) {
    this.settings.sensitivity = Math.max(0.3, Math.min(2.5, v));
    saveSettings(this.settings);
    this.refresh();
    this.onSettings(this.settings);
  }

  /** Mostra a escada e os botões do torneio conforme o salvo. */
  setTourney(t: TourneyState | null, best: number) {
    const q = <T extends HTMLElement>(sel: string) => this.root.querySelector(`[data-panel="tourney"] ${sel}`) as T;
    q('.ladder').innerHTML = ladderHtml(t, best);
    const live = !!t && !t.over;
    const cont = q<HTMLButtonElement>('[data-a="tcont"]'), fresh = q<HTMLButtonElement>('[data-a="tnew"]');
    cont.classList.toggle('hidden', !live);
    if (live) cont.textContent = `Continuar · luta ${t!.stage + 1}`;
    fresh.textContent = live ? 'Recomeçar' : t?.won ? 'Outro torneio' : 'Começar';
    fresh.classList.toggle('quiet', live);
    // a armadura só se escolhe ao começar; no meio do torneio fica a de antes
    q('.t-gear').classList.toggle('hidden', live);
    const lo = t ? LOADOUT_INFO[t.loadout]?.name ?? t.loadout : '';
    q('.t-status').textContent = !t ? (best > 0 ? `Melhor até aqui: venceu ${best} de ${CHAMPIONS.length}.` : '')
      : t.won ? `Campeão do torneio, de ${lo}.`
      : t.over ? `Caiu na luta ${t.stage + 1}. Melhor até aqui: venceu ${best} de ${CHAMPIONS.length}.`
      : `Em andamento, de ${lo}: ${t.stage} vencido${t.stage === 1 ? '' : 's'}, ${t.chances === 0 ? 'nenhuma chance sobrando' : `${t.chances} chance${t.chances > 1 ? 's' : ''} sobrando`}.`;
  }

  setPreset(p: PresetName) { this.presetName = p; this.refresh(); }
  show(v: boolean) { this.root.classList.toggle('hidden', !v); }
  get visible() { return !this.root.classList.contains('hidden'); }
}
