'use client';

import { useEffect, useRef, useState } from 'react';
import Tilt from 'react-parallax-tilt';
import {
  createPublicProjectDirectory, publicDirectoryDescription, publicDirectorySkeleton, publicDirectoryTitle,
} from '../../../client/public-project-directory';

export default function PublicProjectExplorer() {
  const host = useRef<HTMLDivElement>(null);
  const art = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [canTilt, setCanTilt] = useState(false);

  useEffect(() => {
    const root = host.current;
    if (!root) return;
    const directory = createPublicProjectDirectory(null);
    root.append(directory.element);
    directory.refresh();
    setReady(true);
    return () => {
      directory.dispose();
      directory.element.remove();
    };
  }, []);

  useEffect(() => {
    const motion = matchMedia('(prefers-reduced-motion: no-preference)');
    const pointer = matchMedia('(hover: hover) and (pointer: fine)');
    const syncTilt = () => setCanTilt(motion.matches && pointer.matches);
    syncTilt();
    motion.addEventListener('change', syncTilt);
    pointer.addEventListener('change', syncTilt);
    let active = true;
    let animation: { revert(): unknown } | undefined;
    const reset = () => { if (!motion.matches) animation?.revert(); };
    motion.addEventListener('change', reset);
    if (motion.matches) {
      void import('animejs/animation').then(({ animate }) => {
        if (active && motion.matches && art.current) {
          animation = animate(art.current, { opacity: [0.45, 1], translateY: [12, 0], duration: 620, ease: 'outCubic' });
        }
      });
    }
    return () => {
      active = false;
      animation?.revert();
      motion.removeEventListener('change', reset);
      motion.removeEventListener('change', syncTilt);
      pointer.removeEventListener('change', syncTilt);
    };
  }, []);

  return <>
    <header className="public-directory-hero">
      <div className="public-directory-hero-copy"><h1>{publicDirectoryTitle}</h1><p>{publicDirectoryDescription}</p></div>
      <div className="public-directory-visual" aria-hidden="true">
        <Tilt className="public-directory-tilt" tiltEnable={canTilt} tiltMaxAngleX={7} tiltMaxAngleY={9} transitionSpeed={450}>
          <div className="public-directory-art" ref={art} />
        </Tilt>
      </div>
    </header>
    {!ready && <div className="public-directory-content" role="status">
      <span className="skeleton-status">กำลังโหลดโปรเจกต์สาธารณะ</span>
      <div className="public-directory-filters" aria-hidden="true"><span className="skeleton public-directory-search-loading" /></div>
      <div className="public-directory-results-heading" aria-hidden="true"><span className="skeleton skeleton-medium" /></div>
      <div dangerouslySetInnerHTML={{__html:publicDirectorySkeleton()}} />
    </div>}
    <div ref={host} />
  </>;
}
