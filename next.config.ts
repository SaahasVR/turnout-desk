import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // every page reads the database at request time; nothing is cached across requests
  poweredByHeader: false,
  // NEXT_DIST_DIR lets two builds run side by side during development (for example the UI test run); unset in production
  distDir: process.env.NEXT_DIST_DIR || '.next',
  // the Data screen reads deck/deck_numbers.json when the page is opened, so the file must travel with the server bundle
  outputFileTracingIncludes: { '/data': ['./deck/deck_numbers.json'] },
};

export default nextConfig;
