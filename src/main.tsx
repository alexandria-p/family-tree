import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AuthGate } from './components/AuthGate';
import { TreeGate } from './components/TreeGate';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthGate>
      <TreeGate>{(tree, cloud, unsaved) => <App initial={tree} cloud={cloud} initialUnsaved={unsaved} />}</TreeGate>
    </AuthGate>
  </StrictMode>,
);
