import type { Metadata, Viewport } from 'next';
import { Suspense } from 'react';
import type { ReactNode } from 'react';
import UsherDock from '@/components/UsherDock';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Turnout Desk', template: '%s | Turnout Desk' },
  description: 'Attendee growth desk: measure, diagnose, decide and follow through.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <a className="skip" href="#main">
          Skip to the content
        </a>
        <div className="app">
          <div className="app-main">{children}</div>
          {/* The analyst is docked on every screen; it reads the view from the URL. */}
          <Suspense fallback={<div className="usher-dock" aria-busy="true" />}>
            <UsherDock />
          </Suspense>
        </div>
      </body>
    </html>
  );
}
