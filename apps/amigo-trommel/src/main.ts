import { mount } from 'svelte';
import App from './App.svelte';
import { app } from './lib/project/app-state.svelte.js';
import './app.css';

mount(App, { target: document.getElementById('app') as HTMLElement });

// Debug/test handle (state only; no persistence).
(globalThis as { __trommel__?: unknown }).__trommel__ = { app };

// PWA offline support (production web build only; not inside Tauri).
if (import.meta.env.PROD && 'serviceWorker' in navigator && !('__TAURI_INTERNALS__' in window)) {
  void navigator.serviceWorker.register('/sw.js');
}
