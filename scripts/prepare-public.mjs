import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RELEASE_ID, RELEASE_TOKEN } from '../release.mjs';

const root = process.cwd();
const publicDir = join(root, 'public');
const staticFiles = [
  'index.html', 'offline.html', 'manifest.webmanifest', 'sw.js',
  'app.js', 'troopcloud-events.js',
  'styles.css', 'pilot.css', 'troopcloud-forms.css', 'troopcloud-ops.css',
  'troopcloud-night.css', 'troopcloud-premium.css', 'troopcloud-mobile.css',
  'troopcloud-loader.css', 'troopcloud-auth-polish.css', 'troopcloud-final.css',
  'troopcloud-live.css', 'troopcloud-chat.css', 'troopcloud-nav.css',
  'troopcloud-event-day.css', 'troopcloud-event-day.js',
  'troopcloud-supervisor-polish.css', 'troopcloud-supervisor-polish.js',
  'troopcloud-recording-polish.css', 'troopcloud-recording-polish.js',
  'troopcloud-manage-workspace.css', 'troopcloud-manage-workspace.js', 'troopcloud-theme.css', 'troopcloud-release.css', 'troopcloud-light-mode.css', 'troopcloud-mobile-card-refinement.css',
  'troopcloud-logo.webp', 'troopcloud-logo-transparent.png', '_headers'
];
const staticDirectories = ['icons'];

rmSync(publicDir, { recursive: true, force: true });
mkdirSync(publicDir, { recursive: true });
for (const file of staticFiles) {
  cpSync(join(root, file), join(publicDir, file));
}
for (const directory of staticDirectories) {
  cpSync(join(root, directory), join(publicDir, directory), { recursive: true });
}
for (const file of ['index.html', 'app.js', 'sw.js']) {
  const path = join(publicDir, file);
  const source = readFileSync(path, 'utf8');
  if (!source.includes(RELEASE_TOKEN)) throw new Error(file+' is missing the release token');
  writeFileSync(path, source.split(RELEASE_TOKEN).join(RELEASE_ID));
}
console.log('Prepared TroopCloud public assets for release '+RELEASE_ID+'.');
