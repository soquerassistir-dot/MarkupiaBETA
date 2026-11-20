import { bridge } from './neon-bridge.js';
window.markupiaNeonBridge = bridge;
console.info('[Markupia] Neon Auth + Data API. Perfil legado protegido por RLS.');
try {
  await import('./markupia-original.js');
} catch (error) {
  console.error('[Markupia] Falha no inicio da interface:', error);
  document.getElementById('loading-screen')?.classList.add('hidden');
}
