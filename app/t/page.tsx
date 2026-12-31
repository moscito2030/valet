import type { Metadata } from 'next';
import { compatibilityCheck } from '@/lib/legacy-check';
import { TabletEntry } from './entry';

export const metadata: Metadata = {
  title: 'Valet · 平板登錄',
  robots: { index: false, follow: false },
};

export default function TabletPage() {
  return <>
    <span hidden dangerouslySetInnerHTML={{ __html: compatibilityCheck('t') }} />
    <link rel="stylesheet" href="/t.css" />
    <TabletEntry />
  </>;
}
