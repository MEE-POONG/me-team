import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import FormValidationDialogs from './form-validation-dialogs';
import '../public/styles.css';
import '../public/login.css';
import '../public/views.css';
import '../public/task.css';
import '../public/threeui-theme.css';
import '../public/theme-fonts.css';
import '../public/theme.css';

export const metadata: Metadata = {title:'MeTeam · พื้นที่ทำงาน', icons:{icon:'/api/branding/logo'}};
export const viewport: Viewport = {width:'device-width', initialScale:1, viewportFit:'cover', themeColor:'#2155d6'};

export default function RootLayout({children}: {children: ReactNode}) {
  return <html lang="th" data-accent="blue" data-mode="light" suppressHydrationWarning><body><FormValidationDialogs/>{children}</body></html>;
}
