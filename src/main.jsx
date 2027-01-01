import React from 'react';
import { createRoot } from 'react-dom/client';
import Portal from './pages/Portal.jsx';
import Admin from './pages/Admin.jsx';
import './styles.css';

const isAdmin = window.location.pathname.startsWith('/admin');

createRoot(document.getElementById('root')).render(
  <React.StrictMode>{isAdmin ? <Admin /> : <Portal />}</React.StrictMode>,
);
