import { init } from '@superlog/browser';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles.css';

const ingestKey = import.meta.env.VITE_SUPERLOG_INGEST_KEY;

if (ingestKey) {
  init({
    service: 'nexora-messenger-web',
    ingestKey,
    endpoint: 'https://superlog.sh/api/ingest',
    environment: import.meta.env.MODE,
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
