import type { Metadata } from 'next';
import Script from 'next/script';
import { compatibilityCheck } from '@/lib/legacy-check';

export const metadata: Metadata = {
  title: 'Valet · 平板登錄',
  robots: { index: false, follow: false },
};

export default function TabletPage() {
  return <>
    <span hidden dangerouslySetInnerHTML={{ __html: compatibilityCheck('t') }} />
    <link rel="stylesheet" href="/t.css" />
    <main className="tablet-entry">
      <h1>平板登錄</h1>
      <p id="tablet-notice" role="status" />
      <img id="tablet-qr" hidden alt="平板派機 QR Code" />
      <strong id="tablet-code" data-selectable />
      <p id="tablet-error" role="alert" />
      <button className="button subtle" id="tablet-back" hidden>返回收分卡</button>
    </main>
    <Script src="/tablet-device.js" strategy="beforeInteractive" />
    <Script src="/t-legacy.js" />
  </>;
}
