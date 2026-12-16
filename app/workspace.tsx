'use client';

import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { showNotice } from '../client/notice';
import { projectSkeleton, type ProjectSkeletonKind } from '../client/project-skeleton';
import { restoreCachedTheme } from '../client/theme';
import { contentSkeleton } from '../client/ui';
import { mountWorkspace } from '../client/workspace';
import { readWorkspaceData } from '../client/workspace-state';
import { workspaceProjectsSkeleton } from '../client/workspace-summary';
import { teamReportSkeleton } from '../client/team-work-report';
import { initialWorkspaceScope } from '../shared/workspace-state';
import TeamReportIcons from './team-report-icons';

const guideSkeleton = {__html:contentSkeleton('กำลังโหลดคู่มือ…','detail')};
const WorkspaceGuide = dynamic(() => import('./guide/workspace-guide'), {
  loading: () => <div dangerouslySetInnerHTML={guideSkeleton} />,
});

function WorkspaceSkeleton({ profile, project, projectIndex, teamReport }: { profile:boolean; project?:ProjectSkeletonKind; projectIndex:boolean; teamReport:boolean }) {
  return <main className="workspace-skeleton" role="status">
    <span className="skeleton-status">{teamReport ? 'กำลังโหลดรายงานทีม…' : projectIndex ? 'กำลังโหลดโปรเจกต์ทั้งหมด…' : profile ? 'กำลังโหลดโปรไฟล์…' : 'กำลังโหลดพื้นที่ทำงาน…'}</span>
    <div className="shell" aria-hidden="true" inert>
      <aside className="sidebar">
        <div className="brand"><span className="skeleton skeleton-avatar"/><span className="skeleton" style={{width: 90}}/></div>
        <div className="skeleton-stack">
          <div className="skeleton skeleton-control"/>
          {[64, 75, 57, 67, 49].map(width => <div className="skeleton" key={width} style={{width: `${width}%`}}/>)}
        </div>
      </aside>
      <div className="workspace">
        <div className="topbar"><span className="skeleton skeleton-short"/><span className="skeleton skeleton-control skeleton-top-action"/></div>
        {teamReport ? <div id="main" dangerouslySetInnerHTML={{__html:teamReportSkeleton()}}/>
          : projectIndex ? <div id="main" dangerouslySetInnerHTML={{__html:workspaceProjectsSkeleton(8)}}/>
          : project ? <div id="main" className="project-skeleton" dangerouslySetInnerHTML={{ __html: projectSkeleton(project) }}/> : <div id="main" className="skeleton-stack">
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
        </div>}
      </div>
    </div>
  </main>;
}

export default function Workspace({ profile = false, project, projectIndex = false, teamReport = false }: {
  profile?:boolean; project?:ProjectSkeletonKind; projectIndex?:boolean; teamReport?:boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [pageTitle, setPageTitle] = useState('พื้นที่ทำงาน');
  const [guideHost, setGuideHost] = useState<HTMLElement | null>(null);
  // The mounted workspace replaces this placeholder and manages the contents of the host.
  const skeleton = useMemo(() => <WorkspaceSkeleton profile={profile} project={project} projectIndex={projectIndex} teamReport={teamReport}/>, [profile, project, projectIndex, teamReport]);
  useEffect(() => {
    restoreCachedTheme(document.documentElement);
    const host = root.current;
    if (!host) return;
    const controller = new AbortController();
    const scope = initialWorkspaceScope(new URL(location.href));
    const initialRead = scope === undefined ? undefined : readWorkspaceData(scope, controller.signal);
    let unmount: (() => void) | undefined;
    try {
      unmount = mountWorkspace(host, setPageTitle, initialRead, setGuideHost);
    } catch {
      controller.abort();
      setPageTitle('เปิดพื้นที่ทำงานไม่ได้');
      host.textContent = 'เปิดพื้นที่ทำงานไม่ได้';
      showNotice('กรุณารีเฟรชหน้าเว็บเพื่อลองอีกครั้ง', 'เปิดพื้นที่ทำงานไม่ได้');
    }
    return () => { controller.abort(); unmount?.(); };
  }, []);
  return <>
    <title>{`${pageTitle} · MeTeam`}</title>
    <TeamReportIcons />
    <div id="app" ref={root}>{skeleton}</div>
    {guideHost ? createPortal(<WorkspaceGuide />, guideHost) : null}
    <div id="workspace-loading" className="loading-popup" role="status"><span data-loading-message/></div>
  </>;
}
