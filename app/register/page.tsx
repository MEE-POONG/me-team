import type { Metadata } from 'next';
import { workspacePath } from '../../shared/routes';
import RegisterForm from './register-form';
import './register.css';

export const metadata: Metadata = { title: 'สมัครสมาชิก · MeTeam' };
export const dynamic = 'force-dynamic';

export default function RegisterPage() {
  return (
    <div className="register-page">
      <header className="register-header">
        <a className="brand register-brand" href="/">
          <img src="/api/branding/logo" alt="" width={36} height={36} />
          <span>MeTeam</span>
        </a>
        <a className="register-back" href={workspacePath}>กลับไปพื้นที่ทำงาน</a>
      </header>
      <RegisterForm />
    </div>
  );
}
