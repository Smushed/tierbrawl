// Core stylesheet MUST load first so `@layer base, layout, components, utilities;`
// is declared before any eager route CSS (home/packs) emits `@layer components`.
import './styles/app.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
