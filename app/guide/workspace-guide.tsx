'use client';

import { useEffect, useRef } from 'react';
import GuideContent from './guide-content';
import styles from './guide.module.css';

export default function WorkspaceGuide() {
  const guide = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = guide.current;
    if (!container) return;
    const id = location.hash.slice(1);
    const section = id && document.getElementById(id);
    if (section && container.contains(section)) {
      section.scrollIntoView();
      return;
    }
    if (document.activeElement === document.body) {
      const heading = container.querySelector('h1');
      if (heading) {
        heading.tabIndex = -1;
        heading.focus({preventScroll:true});
      }
    }
  }, []);

  return <div className={`${styles.guide} ${styles.workspaceGuide}`} ref={guide}>
    <GuideContent inWorkspace />
  </div>;
}
