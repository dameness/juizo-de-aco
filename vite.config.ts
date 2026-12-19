import { defineConfig, type Plugin } from 'vite';
import { simBuildId } from './src/net/build-id.ts';

/** Impressão digital da sim no jogo compilado (o servidor do online recusa um jogo de outra versão). */
function simId(): Plugin {
  const id = simBuildId();
  return {
    name: 'sim-id',
    apply: 'build',
    // data da compilação: o rodapé do menu mostra de quando é o jogo
    config: () => ({ define: { __SIM_ID__: JSON.stringify(id), __BUILD_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10)) } }),
    generateBundle() { this.emitFile({ type: 'asset', fileName: 'sim-id.txt', source: id }); },
  };
}

export default defineConfig({
  plugins: [simId()],
  // no `npm run dev`, /ws vai para o servidor do online (`npm run server`, porta 8787)
  server: { port: 5173, host: true, proxy: { '/ws': { target: 'ws://localhost:8787', ws: true } } },
  preview: { port: 4173, host: true },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    sourcemap: false,
  },
  optimizeDeps: { exclude: ['jolt-physics'] },
  worker: { format: 'es' },
});
