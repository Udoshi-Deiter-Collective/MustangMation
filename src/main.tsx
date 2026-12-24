import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'framer-motion';
import { initTheme } from './utils/theme';
import { StudioLogin } from './components/StudioLogin';
import { LiveAnnouncer } from './components/LiveAnnouncer';
import './index.css';

initTheme();

createRoot(document.getElementById('root')!).render(
  <MotionConfig reducedMotion="user">
    <StudioLogin />
    <LiveAnnouncer />
  </MotionConfig>,
);
