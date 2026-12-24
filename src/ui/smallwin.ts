// Faixa de janela pequena: avisa (no menu e na pausa; o CSS decide quando aparece) que a janela é menor que o jogo pede,
// ou que o aparelho só tem toque. Dá para fechar; fechada, não volta até recarregar a página. Não lê a sim.

/** Abaixo disto a faixa aparece. */
export const MIN_W = 960, MIN_H = 540;

/** Texto do aviso para a janela `w`×`h`; null se não há o que avisar. `touchOnly`: aparelho sem mouse. */
export function smallWindowText(w: number, h: number, touchOnly: boolean): string | null {
  if (touchOnly) return 'Este jogo precisa de teclado e mouse.';
  if (w >= MIN_W && h >= MIN_H) return null;
  return `Janela pequena: ${w}×${h}. O jogo foi feito para 1024×576 ou mais; maximize a janela ou aperte F11.`;
}

export class SmallWindowNotice {
  private readonly root = document.createElement('div');
  private readonly text = document.createElement('span');
  private closed = false;

  constructor() {
    this.root.id = 'smallwin';
    this.root.setAttribute('role', 'status');
    const x = document.createElement('button');
    x.textContent = '✕';
    x.title = 'Fechar';
    x.addEventListener('click', () => { this.closed = true; this.update(); });
    this.root.append(this.text, x);
    document.getElementById('ui')!.appendChild(this.root);
    addEventListener('resize', () => this.update());
    // a altura da faixa muda quando ela aparece (menu/pausa) ou quebra a linha: o menu desce o mesmo tanto
    new ResizeObserver(() => document.body.style.setProperty('--sw-h', `${this.root.offsetHeight}px`)).observe(this.root);
    this.update();
  }

  private update() {
    const touchOnly = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
    const msg = this.closed ? null : smallWindowText(innerWidth, innerHeight, touchOnly);
    this.text.textContent = msg ?? '';
    this.root.classList.toggle('hidden', !msg);
    document.body.classList.toggle('smallwin', !!msg);
  }
}
