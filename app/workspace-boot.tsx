import { workspaceThemeBootScript } from './workspace-theme-boot';

// Start the request before the workspace JavaScript is ready on a full page load.
const initialSnapshotScript = `(() => {
  if (location.hash) return;
  const path = document.currentScript.parentElement.dataset.snapshot;
  const controller = new AbortController();
  const response = fetch(path, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
  void response.catch(() => {});
  window.meteamInitialSnapshot = { path, controller, response };
})();`;

export default function WorkspaceBoot({ policy, snapshotPath }: {policy: string | null; snapshotPath?: string | null}) {
  const nonce = policy?.match(/'nonce-([a-z\d+/=]+)'/i)?.[1];
  if (!nonce) return null;
  // The HTML parser runs these scripts on document loads. React navigation does
  // not need them because the workspace client loads its own theme and data.
  const scripts = snapshotPath ? [workspaceThemeBootScript, initialSnapshotScript] : [workspaceThemeBootScript];
  const html = scripts.map(script => `<script nonce="${nonce}">${script}</script>`).join('');
  // Browsers hide CSP nonces when React compares the serialized HTML.
  return <div hidden suppressHydrationWarning data-snapshot={snapshotPath ?? undefined} dangerouslySetInnerHTML={{ __html: html }} />;
}
