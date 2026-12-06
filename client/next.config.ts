import type { NextConfig } from "next";

// Backend origin for the /api proxy below (no trailing slash, no /api)
const apiProxyTarget = (process.env.API_PROXY_TARGET || "http://localhost:5000").replace(/\/+$/, "");

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "res.cloudinary.com", // Cloudinary for avatars & image messages
      },
      {
        protocol: "https",
        hostname: "lh3.googleusercontent.com", // Google OAuth profile pictures
      },
    ],
  },

  // Serve the API same-origin: the browser calls /api/* here and Next proxies it
  // to the backend. Auth cookies (refresh token, session hint, OAuth state) are
  // then first-party to the web app, and SameSite=Lax just works.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${apiProxyTarget}/api/:path*` }];
  },
};

export default nextConfig;
