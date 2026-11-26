import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // every page reads the database at request time; nothing is cached across requests
  poweredByHeader: false,
};

export default nextConfig;
