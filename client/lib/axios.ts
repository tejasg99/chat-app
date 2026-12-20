import axios, { AxiosError, AxiosResponse, InternalAxiosRequestConfig } from "axios";
import { useAuthStore } from "@/stores/authStore";
import { API_URL, REQUEST_TIMEOUT_MS } from "@/lib/config";
import { refreshSession } from "@/lib/auth";

const axiosInstance = axios.create({
  baseURL: API_URL,
  // Sends the refresh cookie to /api/auth/*; harmless elsewhere
  withCredentials: true,
  // Give up instead of spinning forever when the API never answers
  timeout: REQUEST_TIMEOUT_MS,
  headers: {
    "Content-Type": "application/json",
  },
});

// A 401 from these means "wrong credentials" or "no session", not "token expired"
const NO_REFRESH_PATHS = [
  "/auth/login",
  "/auth/signup",
  "/auth/refresh-token",
  "/auth/logout",
  "/auth/2fa/verify",
  "/auth/reauth",
];

// ─── Request Interceptor ──────────────────────────────────────────────────────

axiosInstance.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    const { accessToken } = useAuthStore.getState();
    if (accessToken) {
      config.headers.Authorization = `Bearer ${accessToken}`;
    }
    return config;
  },
  (error) => Promise.reject(error),
);

// ─── Response Interceptor ─────────────────────────────────────────────────────
// On a 401, get a new access token (one shared refresh for all parallel
// requests) and retry once. If the session is gone, refreshSession() ends it.

axiosInstance.interceptors.response.use(
  (response: AxiosResponse) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as
      | (InternalAxiosRequestConfig & { _retry?: boolean })
      | undefined;

    const skip =
      !originalRequest ||
      originalRequest._retry ||
      NO_REFRESH_PATHS.some((p) => originalRequest.url?.endsWith(p));

    if (error.response?.status !== 401 || skip) {
      return Promise.reject(error);
    }

    originalRequest._retry = true;
    const token = await refreshSession();
    originalRequest.headers.Authorization = `Bearer ${token}`;
    return axiosInstance(originalRequest);
  },
);

export default axiosInstance;
