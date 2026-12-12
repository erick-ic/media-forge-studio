import { StrictMode } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { applyAccent, getStoredAccent, watchThemeMode } from './lib/themes';
import './index.css';

const root = document.documentElement;
if (!root.dataset.theme) root.dataset.theme = 'light';
applyAccent(getStoredAccent());
watchThemeMode();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
