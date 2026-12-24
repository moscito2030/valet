import type { NextConfig } from 'next';
const config: NextConfig = {
  devIndicators: process.env.NEXT_DIST_DIR === '.next-visual' ? false : undefined,
  distDir: process.env.NEXT_DIST_DIR === '.next-visual' ? '.next-visual' : '.next',
  transpilePackages: ['@valet/deal-viewer'],
  poweredByHeader: false,
  skipTrailingSlashRedirect: true,
  async rewrites() {
    return [{ source: '/manual/', destination: '/manual/index.html' }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ];
  },
};
export default config;
