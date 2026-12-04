// "Add to Home Screen": how to put Meecaad on the phone or tablet home screen (the only way to install it;
// nothing is downloaded). Hidden when the app is already opened from the home screen.
import { useState } from 'react';
import { MonitorSmartphone } from 'lucide-react';
import { Modal } from './Modal';

const standalone = () => {
  try { return window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true; } catch { return false; }
};

export function AddToHomeLink({ onOpen }: { onOpen?: () => void }) {
  const [open, setOpen] = useState(false);
  if (standalone()) return null;
  const apple = /iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;
  return (
    <>
      <button type="button" className="sidebar-link sidebar-link--btn" onClick={() => { setOpen(true); onOpen?.(); }}>
        <MonitorSmartphone size={18} /><span>Add to Home Screen</span>
      </button>
      {open && (
        <Modal open onClose={() => setOpen(false)} title="Add Meecaad to the Home Screen" width="sm"
          footer={<button type="button" className="btn btn-primary" onClick={() => setOpen(false)}>OK</button>}>
          <div className="form-stack">
            <p style={{ margin: 0 }}>Meecaad opens from the home screen like an app, full screen. Nothing is downloaded or installed from a file.</p>
            <div className={apple ? 'mc-note' : ''}>
              <strong>iPad / iPhone (Safari)</strong>
              <ol style={{ margin: '6px 0 0', paddingLeft: 20 }}>
                <li>Tap the <strong>Share</strong> button (square with an arrow).</li>
                <li>Tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>
              </ol>
            </div>
            <div className={apple ? '' : 'mc-note'}>
              <strong>Android tablet / phone (Chrome)</strong>
              <ol style={{ margin: '6px 0 0', paddingLeft: 20 }}>
                <li>Tap the <strong>⋮</strong> menu at the top right.</li>
                <li>Tap <strong>Add to Home screen</strong>, then <strong>Add</strong>.</li>
              </ol>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
