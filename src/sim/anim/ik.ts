// IK analítico de duas juntas para braços (seguindo a espada) e pernas (seguindo os pés).
// Ossos de membro apontam para -Y local; a dobradiça (cotovelo/joelho) gira em torno de X local.
import {
  clamp, q4, qConj, qFromAxisAngle, qFromBasisV, qMul, qNorm, qTwistAngle, v3, vAdd, vAddScaled, vCopy, vCross,
  vDot, vLen, vNorm, vScale, vSub, type Q4, type V3,
} from '../math.ts';

const _d = v3(), _bend = v3(), _e = v3(), _w = v3(), _du = v3(), _df = v3(), _xu = v3(), _yu = v3(), _zu = v3(), _tmp = v3();
const _yf = v3(), _zf = v3(), _qInv = q4(), _rel = q4(), _tw = q4();
const Y_AXIS = { x: 0, y: 1, z: 0 };
/** quanto a dobra anterior cede ao polo por chamada (≤ ~14°/quadro: nunca vira de lado de uma vez) */
const PULL = 0.25;

export interface TwoBoneResult {
  /** Rotações de mundo do osso de cima e do de baixo. */
  upper: Q4; lower: Q4;
  /** Posição da junta do meio e da ponta alcançada. */
  mid: V3; end: V3;
  reach: number;
}

/**
 * Resolve uma cadeia de dois ossos.
 * @param root posição da junta raiz (ombro/quadril)
 * @param target posição desejada da ponta (pulso/tornozelo)
 * @param pole direção para onde a junta do meio deve apontar (cotovelo/joelho)
 * @param bendSign +1: o osso de baixo dobra para +Z local do de cima (braço); -1: para -Z (perna)
 * @param prevBend dobra do quadro anterior (entra e sai; comprimento 0 = sem histórico)
 */
export function solveTwoBone(root: V3, target: V3, l1: number, l2: number, pole: V3, bendSign: number, out: TwoBoneResult, prevBend?: V3): TwoBoneResult {
  vSub(_d, target, root);
  let d = vLen(_d);
  const dist = d;
  // (o mesmo que clamp, escrito aqui: números passados a uma função não embutida viram objetos no heap)
  const dMin = Math.abs(l1 - l2) + 0.005, dMax = l1 + l2 - 0.0005;
  d = d < dMin ? dMin : d > dMax ? dMax : d;
  if (dist < 1e-6) vCopy(_d, { x: 0, y: -1, z: 0 }); else vScale(_d, _d, 1 / dist);
  // direção de dobra: componente do polo perpendicular ao eixo raiz-alvo
  vAddScaled(_bend, pole, _d, -vDot(pole, _d));
  if (vLen(_bend) < 1e-5) { vCross(_bend, _d, { x: 1, y: 0, z: 0 }); }
  vNorm(_bend, _bend);
  if (prevBend) {
    // continuidade: com o alvo quase na direção do polo, o lado do cotovelo fica indefinido e virava de um quadro para o
    // outro (o braço girava meia volta e a arma aparecia invertida na mão). Parte da dobra anterior e só puxa para o polo.
    vAddScaled(_tmp, prevBend, _d, -vDot(prevBend, _d));
    const lp = vLen(_tmp);
    if (lp > 0.2) {
      const pull = PULL * Math.min(1, vLen(vAddScaled(_yf, pole, _d, -vDot(pole, _d))) / Math.max(1e-6, vLen(pole)) * 2);
      vScale(_tmp, _tmp, 1 / lp);
      vAddScaled(_bend, _tmp, _bend, pull);
      vNorm(_bend, _bend);
    }
    vCopy(prevBend, _bend);
  }
  const cA = (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d);
  const cosA = cA < -1 ? -1 : cA > 1 ? 1 : cA;
  const sinA = Math.sqrt(1 - cosA * cosA);
  // cotovelo/joelho
  vScale(_e, _d, l1 * cosA); vAddScaled(_e, _e, _bend, l1 * sinA); vAdd(_e, _e, root);
  vAddScaled(_w, root, _d, d);
  vSub(_du, _e, root); vNorm(_du, _du);
  vSub(_df, _w, _e); vNorm(_df, _df);
  // referencial do osso de cima: y = -dir; z = lado para onde o de baixo dobra (sinal), x = y × z
  vScale(_yu, _du, -1);
  vAddScaled(_zu, _df, _du, -vDot(_df, _du));
  if (vLen(_zu) < 1e-3) vScale(_zu, _bend, -1); // reta: usa o polo (a junta aponta para o polo; o osso dobra ao contrário)
  vNorm(_zu, _zu);
  vScale(_zu, _zu, bendSign);
  vCross(_xu, _yu, _zu); vNorm(_xu, _xu);
  vCross(_zu, _xu, _yu);
  qFromBasisV(out.upper, _xu, _yu, _zu);
  // osso de baixo: mesma dobradiça (x)
  vScale(_yf, _df, -1);
  vCross(_zf, _xu, _yf); vNorm(_zf, _zf);
  qFromBasisV(out.lower, _xu, _yf, _zf);
  vCopy(out.mid, _e); vCopy(out.end, _w);
  out.reach = dist;
  return out;
}

export function newTwoBone(): TwoBoneResult { return { upper: q4(), lower: q4(), mid: v3(), end: v3(), reach: 0 }; }

/**
 * Distribui o twist (pronação) entre antebraço e mão: o antebraço gira em torno do próprio eixo para que a mão
 * precise só de swing. Altera `lower` no lugar e devolve a rotação local da mão.
 */
export function distributeTwist(lower: Q4, hand: Q4, maxTwist: number, outHandLocal: Q4, prev?: { tw: number }, maxStep = Infinity, maxHandTwist = 0): Q4 {
  qMul(_rel, qConj(_qInv, lower), hand);
  qNorm(_rel, _rel);
  let tw = qTwistAngle(_rel, Y_AXIS);
  // com o giro da mão limitado (adaga): perto de meia volta o giro pedido pula de +180° para -180°; fica do lado em que
  // o antebraço já está (senão ele varria de +85° a -85° em poucos quadros e a adaga rodava na mão). Nas outras armas
  // a mão cobre a sobra e trocar de lado ali sai melhor.
  if (maxHandTwist > 0 && prev && prev.tw === prev.tw) { if (tw - prev.tw > Math.PI) tw -= 2 * Math.PI; else if (tw - prev.tw < -Math.PI) tw += 2 * Math.PI; }
  tw = clamp(tw, -maxTwist, maxTwist);
  // continuidade: quando a mão pede ~180° de giro, o limite pulava de +max para -max num quadro (o antebraço dava meia
  // volta e a arma aparecia invertida na mão). Com histórico, o antebraço gira até lá aos poucos; a mão cobre o resto.
  if (prev) {
    if (prev.tw === prev.tw) tw = prev.tw + clamp(tw - prev.tw, -maxStep, maxStep);
    prev.tw = tw;
  }
  qFromAxisAngle(_tw, 0, 1, 0, tw);
  qMul(lower, lower, _tw);
  qNorm(lower, lower);
  qMul(outHandLocal, qConj(_qInv, lower), hand);
  qNorm(outHandLocal, outHandLocal);
  // giro que sobra para a mão (maxHandTwist > 0): o pulso físico gira só ~12°. Pedindo mais (até 150° no armado da
  // adaga) o corpo não acompanhava, o antebraço virava de uma vez para o outro lado e a adaga aparecia invertida. Corta
  // o excesso: a mão fica um pouco fora do pedido, mas o corpo segue o fantasma sem dar volta.
  const ht = maxHandTwist;
  if (ht > 0) {
    const rest = qTwistAngle(outHandLocal, Y_AXIS);
    const cut = rest > ht ? rest - ht : rest < -ht ? rest + ht : 0;
    if (cut) { qFromAxisAngle(_tw, 0, 1, 0, -cut); qMul(outHandLocal, outHandLocal, _tw); qNorm(outHandLocal, outHandLocal); }
  }
  return outHandLocal;
}

/** Rotação de mão a partir da direção da lâmina (+Z local) e da direção do fio verdadeiro (-Y local). */
const _hbz = v3(), _hby = v3(), _hbr = v3(), _hbx = v3(), X_AXIS = { x: 1, y: 0, z: 0 };
export function handFromBlade(out: Q4, bladeDir: V3, edgeDir: V3): Q4 {
  // vetores do módulo (sem objeto novo por chamada: a IK chama isto a cada passo de cada cavaleiro)
  const z = vNorm(_hbz, bladeDir);
  const yRaw = vScale(_hbr, edgeDir, -1);
  const y = vNorm(_hby, vAddScaled(_tmp, yRaw, z, -vDot(yRaw, z)));
  if (vLen(y) < 1e-4) { vCross(y, z, X_AXIS); vNorm(y, y); }
  const x = vCross(_hbx, y, z);
  return qFromBasisV(out, x, y, z);
}

/** world -> local relativo ao pai. */
export function toLocal(out: Q4, parentWorld: Q4, childWorld: Q4): Q4 {
  qMul(out, qConj(_qInv, parentWorld), childWorld);
  return qNorm(out, out);
}

