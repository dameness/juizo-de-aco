// Eventos que a sim emite a cada passo. Render, áudio e UI só reagem a eles (nunca mudam a sim).
import type { V3 } from './math.ts';
import type { Region } from './skeleton.ts';

export type StrikeKind = 'cut' | 'thrust' | 'blunt' | 'kick';

export type SimEvent =
  | { type: 'impact'; pos: V3; normal: V3; speed: number; mat: string }
  | { type: 'footstep'; knight: number; pos: V3; surface: string; heavy: number }
  | { type: 'swing'; knight: number; pos: V3; speed: number; weapon: string; charged: boolean }
  | { type: 'hit'; attacker: number; victim: number; pos: V3; dir: V3; region: Region; kind: StrikeKind; speed: number;
      damage: number; deflected: boolean; gap: boolean; spark: boolean; dent: number; armorLayer: string; bleed: number; heavy: boolean; pieceBroken: boolean;
      /** golpe de contra-ataque logo depois de um parry */
      riposte?: boolean;
      /** foi uma flecha */
      arrow?: boolean }
  | { type: 'arrowShot'; knight: number; arrow: number; pos: V3; power: number; bolt?: boolean; ember?: boolean }
  /** flecha cravou no chão/parede (surface), quebrou, resvalou na armadura, ou foi recolhida */
  | { type: 'arrowStick'; arrow: number; pos: V3; what: 'ground' | 'wall' | 'break' | 'glance' | 'body' | 'horse' | 'shield' }
  | { type: 'arrowPickup'; knight: number; n: number }
  | { type: 'clash'; a: number; b: number; pos: V3; speed: number; parry: boolean; blocker: number;
      /** parou no escudo de quem defendeu: 1 = broquel de aço, 2 = broquel de couro, 3 = escudo grande (madeira) */
      shield?: number }
  /** o escudo rachou e caiu do braço */
  | { type: 'shieldBreak'; knight: number; pos: V3; shield: number }
  | { type: 'sever'; knight: number; bone: number; region: Region; pos: V3; dir: V3; attacker: number; debris: number }
  | { type: 'stagger'; knight: number; strength: number }
  | { type: 'fall'; knight: number; pos: V3 }
  | { type: 'getup'; knight: number }
  | { type: 'roll'; knight: number; pos: V3 }
  | { type: 'kick'; knight: number; victim: number; pos: V3 }
  | { type: 'parry'; knight: number; victim: number; pos: V3; perfect: boolean }
  | { type: 'riposte'; knight: number; power: number }
  /** agarrão: a mão pegou (grab) ou não (miss) */
  | { type: 'grab'; knight: number; victim: number; pos: V3; ok: boolean }
  /** desfecho do agarrão: técnica de quem segura (ok = funcionou) ou quem estava preso se soltou (break) */
  | { type: 'grapple'; knight: number; victim: number; move: GrappleMove; ok: boolean; pos: V3; /** arma que o preso tinha na mão antes da técnica (o aviso do desarme diz qual) */ weapon?: string }
  | { type: 'stun'; knight: number; seconds: number }
  | { type: 'disarm'; knight: number; debris: number; /** quem desarmou (-1: ninguém, ex. a mão caiu sozinha) */ by: number }
  | { type: 'death'; knight: number; killer: number; cause: string; region: Region | 'bleed' | 'fire' | 'none'; pos: V3 }
  | { type: 'execution'; knight: number; victim: number; kind: 'visor' | 'armpit' | 'decap'; pos: V3; duration: number }
  | { type: 'voice'; knight: number; cat: VoiceCat; intensity: number }
  | { type: 'pickup'; knight: number; item: string }
  /** ação de inventário recusada (motivo R_* de br/inv.ts; src/dst já resolvidos, dst -1 se o automático não achou vaga) */
  | { type: 'invFail'; knight: number; reason: number; src: number; dst: number; uid: number }
  | { type: 'loot'; knight: number; kind: string; dur: number }
  /** clean: apertou B sem ferida aberta; none: sem bandagens; mounted: a cavalo não dá; cut: interrompida sem gastar */
  | { type: 'bandage'; knight: number; phase: 'start' | 'done' | 'cut' | 'clean' | 'none' | 'mounted' }
  /** elixir: começou a beber, bebeu, foi interrompido (o frasco não se gasta) ou não pôde (vigor ainda ativo, fôlego e vida cheios) */
  | { type: 'drink'; knight: number; phase: 'start' | 'done' | 'cut' | 'vigor' | 'full' }
  | { type: 'reload'; knight: number; done: boolean }
  /** feiticeiro: começou a conjurar (brasa ou repulsão) */
  | { type: 'cast'; knight: number; spell: 'ember' | 'wave' }
  /** a brasa estourou (num cavaleiro, num cavalo, no mundo ou apagou no ar) */
  | { type: 'emberBurst'; arrow: number; pos: V3; what: 'knight' | 'horse' | 'world' | 'air' }
  /** repulsão: o sopro sai na frente de quem conjurou */
  | { type: 'wave'; knight: number; pos: V3; yaw: number }
  | { type: 'zone'; stage: number; radius: number; nextRadius: number; time: number }
  | { type: 'thunder'; delay: number; intensity: number }
  | { type: 'announce'; text: string }
  /** cavalo: casco, relincho, empinar/pisotear, atropelo, batida no muro, dor, morte */
  | { type: 'horse'; horse: number; what: 'hoof' | 'neigh' | 'stomp' | 'trample' | 'crash' | 'hurt' | 'scream' | 'death'; pos: V3; speed: number }
  /** golpe de lâmina no cavalo */
  | { type: 'horseHit'; horse: number; attacker: number; pos: V3; dir: V3; damage: number; kind: StrikeKind }
  /** montar (on) / desmontar ou cair do cavalo */
  | { type: 'mount'; knight: number; horse: number; on: boolean; thrown: boolean };

export type GrappleMove = 'throw' | 'disarm' | 'pommel' | 'shove' | 'break' | 'release';

export type VoiceCat = 'effort' | 'painLight' | 'painHeavy' | 'agony' | 'choke' | 'death' | 'breath' | 'moan' | 'burn';
