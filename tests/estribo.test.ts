import { expect, it } from 'vitest';
import { measureStirrup } from './medir-estribo.ts';

// a perna do cavaleiro contorna a barriga do cavalo: canela e pé do lado de fora do flanco, com folga de 2 cm
it('no passo, trote e galope a canela e o pé ficam fora do flanco do cavalo', async () => {
  for (const g of ['passo', 'trote', 'galope'] as const) {
    const f = await measureStirrup(g);
    expect(f.shin, g).toBeGreaterThan(0.02);
    expect(f.foot, g).toBeGreaterThan(0.02);
    // a coxa encosta na sela; perto do joelho ela já fica quase rente ao flanco
    expect(f.thigh, g).toBeGreaterThan(-0.07);
  }
}, 120000);
