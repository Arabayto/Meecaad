import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { AuthProvider } from './contexts/AuthContext';
import { ToastProvider } from './contexts/ToastContext';
import './styles/global.css';
import './styles/meecaad.css';

// Install as an app (no download, no APK): the browser's own install is kept for the "Install app" button
// in the top bar instead of the browser's pop-up. The service worker makes the app installable.
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  (window as any).__mcInstall = e;
  window.dispatchEvent(new Event('mc-install-ready'));
});
window.addEventListener('appinstalled', () => {
  (window as any).__mcInstall = null;
  (window as any).__mcInstalled = true;
  window.dispatchEvent(new Event('mc-install-ready'));
});
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ToastProvider>
      <AuthProvider>
        <App />
      </AuthProvider>
    </ToastProvider>
  </React.StrictMode>,
);
