import { StrictMode } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { applyTheme, getStoredTheme } from './lib/themes';
import './index.css';

applyTheme(getStoredTheme());

ReactDOM.createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
