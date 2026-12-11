import React from 'react';
import ReactDOM from 'react-dom/client';
import { initCortexAPI } from './api/cortexApi.js';
import App from './App.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import './index.css';

async function bootstrap() {
  await initCortexAPI();
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>
  );
}

bootstrap();
