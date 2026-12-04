import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import '@fontsource-variable/jetbrains-mono';
import App from './App';
import { ThemeProvider } from './theme/ThemeContext';
import { discardLegacyWorkspaceDrafts } from './workbench/workspaceDraftStorage';
import './styles.css';

discardLegacyWorkspaceDrafts();

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <ThemeProvider>
            <BrowserRouter>
                <App />
            </BrowserRouter>
        </ThemeProvider>
    </React.StrictMode>
);
