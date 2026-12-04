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
        <section className="auth-card" aria-busy="true">
          <h1>สมัครสมาชิก</h1>
          <p role="status">กำลังเตรียมฟอร์มสมัครสมาชิก…</p>
        </section>
      </main>
    </div>
  );
}
