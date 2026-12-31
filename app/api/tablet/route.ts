import QRCode from 'qrcode';
import { checkOrigin, errorResponse } from '@/lib/http';
import { tabletStore } from '@/lib/store';
import { deviceHash, requireTablets } from '@/lib/storage/tablets';

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const hash = deviceHash(request);
    const tablets = requireTablets(await tabletStore());
    const { code, assignment } = await tablets.register(hash);
    // The QR contains only a public identifier. Render once on the server so
    // even Silk 50 can display it with a plain image element.
    const qr = request.headers.get('x-valet-code') === code ? undefined
      : await QRCode.toDataURL('VALET:' + code, { scale: 16, margin: 4, errorCorrectionLevel: 'M' });
    return Response.json({ code, qr, assignment }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return errorResponse(error); }
}
