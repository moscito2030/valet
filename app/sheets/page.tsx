import type { Metadata } from 'next';
import { Sheets } from './sheets';
import './sheets.css';

export const metadata: Metadata = { title: '計分紙' };

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ event?: string; round?: string }>;
}) {
  const { event, round } = await searchParams;
  return <Sheets event={event} round={round} />;
}
