'use client';

import { useEffect, useRef } from 'react';
import { showNotice } from '../client/notice';
import { readWorkspaceData } from '../client/workspace-state';
import { parseWorkspaceRoute } from '../shared/routes';

function WorkspaceSkeleton({ profile }: { profile: boolean }) {
  return <main className="workspace-skeleton" role="status">
    <span className="skeleton-status">{profile ? 'กำลังโหลดโปรไฟล์…' : 'กำลังโหลดพื้นที่ทำงาน…'}</span>
    <div aria-hidden="true">
      <aside className="sidebar">
        <div className="brand"><span className="skeleton skeleton-avatar"/><span className="skeleton" style={{width: 90}}/></div>
        <div className="skeleton-stack">
          <div className="skeleton skeleton-control"/>
          {[64, 75, 57, 67, 49].map(width => <div className="skeleton" key={width} style={{width: `${width}%`}}/>)}
        </div>
      </aside>
      <div className="workspace">
        <div className="topbar"><span className="skeleton skeleton-short"/><span className="skeleton skeleton-control skeleton-top-action"/></div>
        <div id="main" className="skeleton-stack">
          <div className="heading">
            <div className="skeleton-stack skeleton-page-title"><span className="skeleton skeleton-heading"/><span className="skeleton skeleton-medium"/></div>
            <span className="skeleton skeleton-control skeleton-top-action"/>
          </div>
          {profile ? <div className="profile-layout">
            <div className="profile-editor">
              <div className="profile-card skeleton-stack">
                <span className="skeleton skeleton-short"/>
                {[0, 1].map(index => <div className="skeleton-stack" key={index}>
                  <span className="skeleton skeleton-short"/><span className="skeleton skeleton-control"/>
                </div>)}
                <span className="skeleton skeleton-block"/>
              </div>
              <div className="profile-card skeleton-stack"><span className="skeleton skeleton-medium"/><span className="skeleton skeleton-control"/></div>
            </div>
            <div className="profile-card skeleton-stack">
              <span className="skeleton skeleton-short"/><span className="skeleton skeleton-avatar"/>
              <span className="skeleton skeleton-medium"/>
            </div>
          </div> : <>
          <div className="stats">
            {[0, 1, 2, 3].map(index => <div className="stat skeleton-stack" key={index}><span className="skeleton skeleton-medium"/><span className="skeleton skeleton-number"/></div>)}
          </div>
          <div className="skeleton skeleton-block"/>
          <div className="skeleton skeleton-block"/>
          </>}
        </div>
      </div>
    </div>
  </main>;
}

export default function Workspace({ profile = false }: { profile?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(location.search);
    const route = parseWorkspaceRoute(location.pathname);
    const initialRead = !location.hash && !params.has('auth') && params.get('forgot') !== '1'
      ? readWorkspaceData(route?.page === 'project' ? route.projectId : null, controller.signal)
      : undefined;
    let active = true;
    let unmount: (() => void) | undefined;
    import('../client/workspace').then(({mountWorkspace}) => {
      if (active && root.current) unmount = mountWorkspace(root.current, initialRead);
    }).catch(() => {
      if (!active || !root.current) return;
      root.current.textContent = 'เปิดพื้นที่ทำงานไม่ได้';
      showNotice('กรุณารีเฟรชหน้าเว็บเพื่อลองอีกครั้ง', 'เปิดพื้นที่ทำงานไม่ได้');
    });
    return () => { active = false; controller.abort(); unmount?.(); };
  }, []);
  return <>
    <div id="app" ref={root}><WorkspaceSkeleton profile={profile}/></div>
    <div id="workspace-loading" className="loading-popup" role="status"><span data-loading-message/></div>
  </>;
}
