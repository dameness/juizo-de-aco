# Assets: o que o dono baixa

Tudo é opcional: sem estes arquivos o jogo roda com placeholders (cavaleiro procedural de placas, cenário de blocos com
texturas procedurais, sons sintetizados). Cada fase roda `npm run assets` de novo: o que chegou entra.

## Como entregar à sessão na nuvem
1. No PC, crie a pasta `assets/raw/` com as subpastas abaixo e coloque os arquivos.
2. Zipe a pasta mantendo o caminho: `zip -r assets-raw.zip assets/raw`.
3. No GitHub, em `dameness/juizo-de-aco` → Releases → *Draft a new release* → tag `assets-raw` → anexe `assets-raw.zip`
   (pode marcar como pre-release). Repositório privado: o zip fica privado.
4. Avise a sessão. Ela roda `npm run assets:fetch && npm run assets`.
   Alternativa sem Release: rodar `npm run assets` no próprio PC e commitar `public/assets/models` e `public/assets/sfx`.

## 1. Mixamo (login Adobe) → `assets/raw/mixamo/`
- Personagem: use o **Y Bot** (ou o cavaleiro do item 2, se auto-riggar bem). Todas as animações no **mesmo** esqueleto.
- Opções de download de cada animação: **Format FBX Binary (.fbx)**, **Skin: Without Skin**, **Frames per Second: 30**,
  **Keyframe Reduction: none**. Marque **In Place** quando a opção existir (andar, correr, strafe, rastejar).
- Baixe uma de cada (os nomes do Mixamo mudam; procure pelos termos):
  - `idle`: "Sword And Shield Idle" ou "Great Sword Idle"
  - `andar`, `correr`, `strafe-esq`, `strafe-dir`, `andar-tras`: "Great Sword Walk", "Great Sword Run", "Great Sword Strafe"
  - cortes: "Great Sword Slash" (vários), "Sword And Shield Slash", "Great Sword High Spin Attack"
  - estocadas: "Great Sword Jump Attack" não; use "Sword Stab" / "Stabbing"
  - carregado: "Great Sword Power Up" + "Great Sword Slash (2)"
  - cambalhotas: "Sword And Shield Roll" / "Stand To Roll" / "Running Dive Roll", e "Dodging" (4 direções)
  - reações: "Great Sword Impact", "Sword And Shield Impact", "Head Hit", "Stomach Hit"
  - quedas e levantar: "Falling Back Death", "Getting Up" (de costas), "Stand Up" / "Getting Up From Stomach" (de bruços)
  - ferido: "Injured Crawl" / "Crawling", "Injured Idle", morte: "Dying", "Sword And Shield Death"
  - execução/apunhalar: "Stabbing", "Sword And Shield Kick" (chute)
- Salve com nomes curtos em português (ex.: `corte-alto-dir.fbx`).

## 2. Cavaleiro de placa → `assets/raw/cavaleiro/`
- Sketchfab (filtro *Downloadable* + licença **CC Attribution**) ou Fab (gratuito, licença que permita uso fora da Unreal).
- Busque "medieval knight plate armor", "gothic armor", "full plate armour". Prefira peças separadas
  (elmo, peitoral, braços, manoplas, pernas) e < 60k triângulos.
- Baixe em **glTF/GLB** (ou FBX). Anote autor e link para `docs/CREDITOS.md`.

## 3. Kits de castelo e vila → `assets/raw/kits/`
- Sketchfab/Fab: "medieval castle ruins kit", "modular castle wall", "medieval village houses", "gallows", "cart".
- glTF/GLB ou FBX. Licença CC0 ou CC-BY.

## 4. Sons (freesound.org, login) → `assets/raw/sons/<categoria>/`
Licença **CC0** ou **CC-BY** (anote autor). WAV/FLAC/OGG. Categorias (nome da pasta = categoria):
- `esforco` (grunhidos de golpe), `dor-leve`, `dor-forte`, `agonia`, `engasgo`, `morte`, `ofegante`, `gemido`
  — de preferência 2 ou 3 vozes masculinas diferentes, várias tomadas de cada.
- `aco-aco` (lâmina contra lâmina), `aparo` e `aparo-perfeito` (lâmina desviando com tinido longo), `aco-placa` (resvalo/ricochete), `amassado` (metal amassando), `corte-carne`,
  `osso`, `estocada-malha`, `passo-armadura`, `fogo`, `chuva`, `trovao`, `corvo`, `sino`.
- Termos úteis: "sword clash", "sword hit armor", "metal impact dent", "flesh stab", "bone break", "chainmail",
  "armor footsteps", "male scream pain", "male grunt", "death gasp", "choking".

## O que a sessão faz sozinha
- Texturas procedurais (`scripts/gen-textures.ts`) — substituem o Poly Haven, que não está na allowlist da nuvem.
  Se o host for liberado (`api.polyhaven.com`, `dl.polyhaven.org`), dá para trocar por CC0 reais.
  Cada material são dois arquivos em `public/assets/gen/`: `*_albedo` (cor) e `*_nra` (relevo em RG, aspereza em B, cavidade
  em A). Os quatro chãos do vale dividem `terrain_normal` (relevo da lama e da pedra) e `terrain_detail` (um canal por chão).
  ~5 MB no total, ~7 s para gerar (em paralelo). Todas emendam nas bordas: ruído novo usa `tfbm`/`tridge`.
- Árvores procedurais com `@dgreenheck/ez-tree` (npm) na F5.
- Sons sintetizados em tempo real (Web Audio) para todas as categorias acima.
