import * as offline from './lib/offline';
import { applySkin } from './lib/skins';
import { createRoot } from 'react-dom/client';
import { App } from './components/App';
import * as actions from './lib/actions';
import { engine } from './lib/engine';
import * as exporter from './lib/exporter';
import * as store from './lib/store';
import * as timeline from './lib/timeline';
import * as tracker from './lib/tracker';
import * as autosave from './lib/autosave';
import { watchProxies } from './lib/proxies';
import * as report from './lib/report';

// handle for debugging from DevTools (and automated tests)
(window as unknown as { __mini: unknown }).__mini = { store, actions, timeline, exporter, engine, tracker, autosave, report, offline };

applySkin();
tracker.startTracker();
autosave.startAutosave();
store.editHooks.add(tracker.trackEdit);
watchProxies();
createRoot(document.getElementById('root')!).render(<App />);

// fade the splash (index.html) once the editor has painted; on a fast start it still gets a brief, unhurried moment
const splash = document.getElementById('splash');
if (splash) {
  const MIN_MS = 700;
  const ready = () => {
    if (!document.getElementById('root')!.firstElementChild) return requestAnimationFrame(ready);
    requestAnimationFrame(() => setTimeout(() => {
      splash.classList.add('done');
      setTimeout(() => splash.remove(), 400);
    }, Math.max(0, MIN_MS - performance.now())));
  };
  requestAnimationFrame(ready);
}
