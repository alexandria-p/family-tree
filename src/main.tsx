import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AuthGate } from './components/AuthGate';
import { TreeGate } from './components/TreeGate';

// iOS slides the whole page up to make room for the on-screen keyboard and, as the page itself never
// scrolls, can leave it there after the keyboard closes: what you see is then drawn higher than where
// taps land, so a tap hits whatever is a centimetre or two below. Put the page back once typing stops.
function settlePage() {
  if (document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) return;
  if (window.scrollY || window.scrollX || document.documentElement.scrollTop || document.body.scrollTop) {
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }
}
document.addEventListener('focusout', () => setTimeout(settlePage, 50));
window.visualViewport?.addEventListener('resize', () => setTimeout(settlePage, 50));
window.addEventListener('scroll', () => setTimeout(settlePage, 50), { passive: true });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthGate>
      <TreeGate>{(tree, cloud, unsaved) => <App initial={tree} cloud={cloud} initialUnsaved={unsaved} />}</TreeGate>
    </AuthGate>
  </StrictMode>,
);
