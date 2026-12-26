# Juízo de Aço

Battle royale de cavaleiros em armadura de placa no browser: combate de espada físico (ragdoll ativo), gore, vale sombrio.
Jogo original, uso pessoal do dono. Especificação completa: `docs/DESIGN.md`. Decisões de gosto: `docs/DECISOES.md`.
Diário por fase: `docs/DIARIO.md`. Assets: `docs/ASSETS.md`. Créditos: `docs/CREDITOS.md`.

## Ambiente
- Sessão Claude na nuvem: container Linux sem GPU, rede com allowlist (npm/GitHub ok; Poly Haven/OpenGameArt não).
- Branch de trabalho: `main` (versão de câmera livre, a principal). A clássica fica guardada em `claude/versao-classica` (não publicada). Cada fase: commit, push. Nada sobrevive sem push.
- O dono joga e mede no PC dele (Ubuntu, GPU integrada modesta). Fale em português, respostas curtas.

## Comandos
- `npm run dev` (gera texturas e abre http://localhost:5173) · `npm test` (vitest) · `npm run typecheck`
- `npm run shots` (prints em `shots/`, Baixo e Ultra; `-- --presets=minimo` para o padrão do jogo; `CHROME=<binário>` usa outro Chromium, ex.: o do @sparticuz na nuvem) · `npm run bench` (ms/quadro em `bench/`; `-- --headed` no PC com GPU)
- `node scripts/prof-entrada.ts [--modes=duelo,br] [--presets=minimo,baixo] [--dist=<pasta do vite build>]` (travadas do clique no menu até jogar, por modo e preset; separa as atrás da tela de carregamento das visíveis)
- `npm run server` (online: salas + jogo compilado na porta 8787; `npm run build` antes)
- Jogador novo: `node scripts/novato.ts [--diff=escudeiro] [--byfoe]` (quanto um iniciante roteirizado apanha; calibrar dificuldade) · `node scripts/playtest.ts licao|bandagem|morte|menu|aparo|pausa [LxA]` (o que ele vê, com prints em `shots/tmp/`) · `node scripts/prof-trocas.ts [--preset=minimo] [--modos=licao,duelo,times,br] [--max=2]` (shaders recompilados ao trocar de partida; da 2ª volta em diante tem de dar ~0)
- `node scripts/video.ts <nome> "<query>" [s]` (clipe + quadros em `videos/`) · `npm run assets` · `npm run assets:fetch` · `npm run icones` (refaz o atlas de ícones do inventário em `public/icons/` depois de mudar modelo de arma/armadura)
- Parâmetros de URL: `scene=sandbox|duel|br|bench|menu|vale`, `map=valley|courtyard`, `wx=0..1` (clima), `preset=minimo|baixo|medio|alto|ultra`, `backend=webgl2|webgpu`,
  `seed=N`, `stats` (abre o F3), `shot=<cena>`, `allbots`/`zs=0.2` (BR só de bots / zona mais rápida), `off=bloom,ao,...` (desliga nós de pós do Médio para cima, para depurar), `fixo` (sem ajuste automático de qualidade),
  `manter=0|1` (guardar os shaders entre partidas: padrão ligado no WebGL2 e desligado no WebGPU),
  `msaa=0|2|4` (bordas da cena no Mínimo e no Baixo, para medir).

## Arquitetura (regras)
- `src/sim/`: simulação pura a 60 Hz, sem three.js/DOM/`Math.random` (teste garante). Roda em Node e no browser.
- Todo cavaleiro é dirigido por `InputFrame` (jogador, bot e rede). Bordas de botão são detectadas na sim.
- `src/render/`, `src/audio/`, `src/ui/` só leem o estado da sim e os `SimEvent`s; nunca a alteram.
- Luz: o cenário usa `LiteMaterial` (`light.ts`) com o mapa assado (`lightbake.ts`), em todos os presets. Objeto novo que se
  mexe: `castsShadow(o)`; o que deve aparecer no chão molhado do pátio: `mirrored(o)` (`layers.ts`). Efeito transparente:
  `mrtNode = effectOutputs()`; se for fino e veloz (chuva, faísca), `effectOutputs(opacidade)`, senão some no Alto e no Ultra.
  O jogo tem de ser bonito no Mínimo (padrão), sem custar fps ali.
- Conteúdo em `data/*.json` (espadas, armadura, dano, loot, vozes). Tabela de dano tem teste.
- Seed por partida; `sim.recordInputs` + seed reproduzem um bug.
- Jolt via `jolt-physics/wasm-compat` (mesmo binário em Node e browser). Libere objetos WASM criados com `new` (`J.destroy`).
- Sem frameworks de ECS/estado/UI. UI é DOM + CSS. Dependência nova só se poupar semanas.

## Validação
- `npm test` verde antes de cada commit de fase. Console do browser sem erros em todas as cenas (`npm run shots` falha se houver).
- Na nuvem os prints/bench rodam em WebGL2/SwiftShader. WebGPU (padrão no Alto e no Ultra, onde o navegador tem): `node scripts/webgpu.ts`
  valida shaders, pipelines e comandos sem placa; `--foto` desenha por software (minutos por cena). Velocidade, só no PC.
