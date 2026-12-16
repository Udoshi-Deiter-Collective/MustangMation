import { createRoot } from 'react-dom/client';
import { initTheme } from './utils/theme';
import { StudioLogin } from './components/StudioLogin';
import './index.css';

initTheme();

createRoot(document.getElementById('root')!).render(<StudioLogin />);
