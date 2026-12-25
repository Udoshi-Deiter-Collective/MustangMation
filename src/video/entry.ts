// bundle() entry point only (scripts/build-video.ts). The app must never import this file.
import { registerRoot } from 'remotion';
import { Root } from './Root';

registerRoot(Root);
