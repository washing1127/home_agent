import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AppRuntime } from './app/AppRuntime';
const root = document.getElementById('root');
if (!root) throw new Error('Application root is missing.');
createRoot(root).render(<StrictMode><BrowserRouter><AppRuntime /></BrowserRouter></StrictMode>);

if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/service-worker.js', { scope: '/' });
}
