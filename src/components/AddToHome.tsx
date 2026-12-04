// "Install app" in the top bar (like big web apps do). Android / Chrome / Edge: the browser's own install
// window opens. iPad / iPhone (Safari has none): two short steps to Add to Home Screen. Nothing is downloaded.
// Hidden once the app is installed or opened from the home screen.
import { useEffect, useState } from 'react';
import { MonitorDown } from 'lucide-react';
import { Modal } from './Modal';

const standalone = () => {
  try { return window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true; } catch { return false; }
};
const isApple = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && 'ontouchend' in document);

export function InstallAppButton() {
  const [, tick] = useState(0);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    const on = () => tick((n) => n + 1);
    window.addEventListener('mc-install-ready', on);
    return () => window.removeEventListener('mc-install-ready', on);
  }, []);
  const w = window as any;
  if (standalone() || w.__mcInstalled) return null;
  // Show it where installing works: a browser that offered its install window, or Safari on iPad / iPhone.
  if (!w.__mcInstall && !isApple()) return null;
  const install = async () => {
    const prompt = w.__mcInstall;
    if (!prompt) { setHelp(true); return; }
    prompt.prompt();
    try { await prompt.userChoice; } catch { /* closed */ }
    w.__mcInstall = null;
    tick((n) => n + 1);
  };
  return (
    <>
      <button type="button" className="install-btn" onClick={install} aria-label="Install Meecaad as an app">
        <MonitorDown size={17} /><span>Install<span className="install-btn__more"> app</span></span>
      </button>
      {help && (
        <Modal open onClose={() => setHelp(false)} title="Install Meecaad" width="sm"
          footer={<button type="button" className="btn btn-primary" onClick={() => setHelp(false)}>OK</button>}>
          <div className="form-stack">
            <p style={{ margin: 0 }}>Meecaad then opens from the Home Screen like an app, full screen.</p>
            <ol style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 6 }}>
              <li>Tap the <strong>Share</strong> button (the square with an arrow ↑) in Safari.</li>
              <li>Tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>
            </ol>
          </div>
        </Modal>
      )}
    </>
  );
}
