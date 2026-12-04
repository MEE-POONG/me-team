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
    <div id="app" ref={root}><main className="startup"><img src="/mark.svg" alt="" width={40} height={40}/><p>กำลังเปิดพื้นที่ทำงาน…</p></main></div>
    <div id="messages" role="status" aria-live="polite"/>
  </>;
}
