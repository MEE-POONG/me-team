'use client';

import { useEffect, useRef } from 'react';

export default function Workspace() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    let unmount: (() => void) | undefined;
    import('../client/workspace').then(({mountWorkspace}) => {
      if (active && root.current) unmount = mountWorkspace(root.current);
    }).catch(() => {
      if (active && root.current) root.current.textContent = 'เปิดพื้นที่ทำงานไม่ได้ กรุณารีเฟรชหน้าเว็บเพื่อลองอีกครั้ง';
    });
    return () => { active = false; unmount?.(); };
  }, []);
  return <>
    <div id="app" ref={root}><main className="startup"><img src="/api/branding/logo" alt="" width={40} height={40}/><div className="loading-notice" role="status"><span className="loading-spinner" aria-hidden="true"/><span data-loading-message>กำลังโหลดพื้นที่ทำงาน…</span></div></main></div>
    <div id="workspace-loading" className="loading-notice loading-popup" role="status"><span className="loading-spinner" aria-hidden="true"/><span data-loading-message/></div>
    <div id="messages" role="status" aria-live="polite"/>
  </>;
}
