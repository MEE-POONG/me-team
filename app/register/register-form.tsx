'use client';

import { useEffect, useRef } from 'react';
import { showAuth } from '../../client/auth';
import { workspacePath } from '../../shared/routes';

export default function RegisterForm() {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (root.current) showAuth(root.current, async () => location.assign(workspacePath), { registrationPage: true });
  }, []);

  return (
    <div className="register-content" ref={root}>
      <main className="auth-page">
        <section className="auth-card">
          <h1>สมัครสมาชิก</h1>
          <div className="content-skeleton" role="status">
            <span className="skeleton-status">กำลังเตรียมฟอร์มสมัครสมาชิก…</span>
            <div className="skeleton-stack" aria-hidden="true">
              <span className="skeleton skeleton-medium"/>
              {Array.from({ length: 5 }, (_, index) => <div className="skeleton-field" key={index}>
                <span className="skeleton skeleton-short"/><span className="skeleton skeleton-control"/>
              </div>)}
              <span className="skeleton skeleton-control"/>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
