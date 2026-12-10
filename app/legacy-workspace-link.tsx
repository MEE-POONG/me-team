'use client';

import { useEffect } from 'react';
import { workspacePath } from '../shared/routes';

export default function LegacyWorkspaceLink() {
  useEffect(() => {
    function openWorkspace() {
      const url = new URL(window.location.href);
      const auth = url.searchParams.get('auth');
      const fragment = new URLSearchParams(url.hash.slice(1));
      const isGoogleResult = auth === 'google-success' || auth === 'google-error';

      if (url.pathname !== '/' || (!isGoogleResult && !['reset', 'task-invite', 'project-invite'].some(key => fragment.has(key)))) return;

      url.pathname = workspacePath;
      window.location.replace(url);
    }

    openWorkspace();
    window.addEventListener('hashchange', openWorkspace);
    return () => window.removeEventListener('hashchange', openWorkspace);
  }, []);

  return null;
}
