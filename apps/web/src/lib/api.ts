export interface ProblemDetails {
  type?: string;
  title: string;
  status: number;
  detail: string;
  code?: string;
  requestId?: string;
  invalidParams?: Array<{ name: string; reason: string }>;
}

export class ApiProblemError extends Error {
  public problem: ProblemDetails;

  constructor(problem: ProblemDetails) {
    super(problem.detail || problem.title || "An API error occurred");
    this.name = "ApiProblemError";
    this.problem = problem;
  }
}

const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:4000/api/v1";

/** Returns true when Strict API Mode is enforced (never fall back to local mocks or synthetic tokens). */
export function isStrictApiMode(): boolean {
  if (
    typeof window !== "undefined" &&
    (window as { __JEWELCORE_STRICT_API__?: boolean }).__JEWELCORE_STRICT_API__ !==
      undefined
  ) {
    return Boolean(
      (window as { __JEWELCORE_STRICT_API__?: boolean })
        .__JEWELCORE_STRICT_API__,
    );
  }
  return process.env.NEXT_PUBLIC_STRICT_API === "true";
}

export function getApiErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiProblemError) {
    return err.problem.detail || err.problem.title || fallback;
  }
  if (err instanceof Error && err.message) {
    const msg = err.message.trim();
    if (
      msg === "Failed to fetch" ||
      msg === "Load failed" ||
      msg.startsWith("NetworkError")
    ) {
      return fallback;
    }
    return msg;
  }
  return fallback;
}

export type ApiConnectivityStatus = "online" | "offline" | "error";

export interface ApiConnectivityEventDetail {
  status: ApiConnectivityStatus;
  detail?: string;
  apiBaseUrl: string;
  timestamp: number;
}

// Default Store ID for multi-tenant showroom context (INV-11)
export const DEFAULT_STORE_ID = "0192e300-0001-7000-8000-000000000001";

class ApiClient {
  private activeStoreId: string = DEFAULT_STORE_ID;
  private token: string | null = null;
  private connectivityStatus: ApiConnectivityStatus = "online";
  private lastConnectivityDetail: string | undefined;

  public getApiBaseUrl(): string {
    if (
      typeof window !== "undefined" &&
      (window as { __JEWELCORE_API_URL__?: string }).__JEWELCORE_API_URL__
    ) {
      return (window as { __JEWELCORE_API_URL__?: string })
        .__JEWELCORE_API_URL__!;
    }
    return API_BASE_URL;
  }

  public getConnectivity(): {
    status: ApiConnectivityStatus;
    detail?: string;
  } {
    return {
      status: this.connectivityStatus,
      detail: this.lastConnectivityDetail,
    };
  }

  public emitConnectivity(
    status: ApiConnectivityStatus,
    detail?: string,
  ): void {
    const changed =
      this.connectivityStatus !== status ||
      this.lastConnectivityDetail !== detail;
    this.connectivityStatus = status;
    this.lastConnectivityDetail = detail;
    if (changed && typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent<ApiConnectivityEventDetail>("jewelcore:api-connectivity", {
          detail: {
            status,
            detail,
            apiBaseUrl: this.getApiBaseUrl(),
            timestamp: Date.now(),
          },
        }),
      );
    }
  }

  public setStoreId(storeId: string) {
    this.activeStoreId = storeId;
    if (typeof window !== "undefined") {
      localStorage.setItem("jewelcore_store_id", storeId);
    }
  }

  public getStoreId(): string {
    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("jewelcore_store_id");
      if (stored) return stored;
    }
    return this.activeStoreId;
  }

  public setToken(token: string | null) {
    this.token = token;
    if (typeof window !== "undefined") {
      if (token) {
        localStorage.setItem("jewelcore_token", token);
      } else {
        localStorage.removeItem("jewelcore_token");
      }
    }
  }

  public getToken(): string | null {
    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("jewelcore_token");
      if (stored) return stored;
    }
    return this.token;
  }

  public setRefreshToken(token: string | null) {
    if (typeof window !== "undefined") {
      if (token) {
        localStorage.setItem("jewelcore_refresh_token", token);
      } else {
        localStorage.removeItem("jewelcore_refresh_token");
      }
    }
  }

  public getRefreshToken(): string | null {
    if (typeof window !== "undefined") {
      return localStorage.getItem("jewelcore_refresh_token");
    }
    return null;
  }

  private refreshPromise: Promise<string | null> | null = null;

  public async refreshTokenSilently(): Promise<string | null> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    const refreshToken = this.getRefreshToken();
    const existingToken = this.getToken();

    // If we have neither a refresh token nor an existing session token, do not attempt refresh or expire session
    if (!refreshToken && !existingToken) {
      return null;
    }

    this.refreshPromise = (async () => {
      try {
        if (!refreshToken) {
          if (isStrictApiMode()) {
            if (existingToken) {
              this.handleSessionExpired();
            }
            return null;
          }
          // Standalone demo mode: renew client token without backend refresh token
          if (existingToken && typeof window !== "undefined") {
            const renewed = "mock-jwt-refreshed-session-" + Date.now();
            this.setToken(renewed);
            window.dispatchEvent(
              new CustomEvent("jewelcore:token-refreshed", {
                detail: { token: renewed },
              }),
            );
            return renewed;
          }
          return null;
        }

        const res = await fetch(`${this.getApiBaseUrl()}/auth/refresh`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-store-id": this.getStoreId(),
          },
          credentials: "include",
          body: JSON.stringify({ refreshToken }),
        });

        if (!res.ok) {
          if (!isStrictApiMode() && existingToken && typeof window !== "undefined") {
            const renewed = "mock-jwt-refreshed-session-" + Date.now();
            this.setToken(renewed);
            window.dispatchEvent(
              new CustomEvent("jewelcore:token-refreshed", {
                detail: { token: renewed },
              }),
            );
            return renewed;
          }
          throw new Error("Session refresh rejected");
        }

        const body = (await res.json()) as {
          data?: { accessToken?: string; refreshToken?: string };
        };
        const newAccessToken = body.data?.accessToken;
        if (newAccessToken) {
          this.setToken(newAccessToken);
          if (body.data?.refreshToken) {
            this.setRefreshToken(body.data.refreshToken);
          }
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("jewelcore:token-refreshed", {
                detail: { token: newAccessToken },
              }),
            );
          }
          return newAccessToken;
        }
        return null;
      } catch {
        if (refreshToken) {
          this.handleSessionExpired();
        }
        return null;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }

  private handleSessionExpired() {
    this.setToken(null);
    this.setRefreshToken(null);
    if (typeof window !== "undefined") {
      localStorage.removeItem("jewelcore_user");
      localStorage.setItem("jewelcore_logged_out", "true");
      window.dispatchEvent(new CustomEvent("jewelcore:session-expired"));
    }
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
    isRetry = false,
  ): Promise<T> {
    const apiBaseUrl = this.getApiBaseUrl();
    const url = endpoint.startsWith("http")
      ? endpoint
      : `${apiBaseUrl}${endpoint.startsWith("/") ? "" : "/"}${endpoint}`;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-store-id": this.getStoreId(),
      ...((options.headers as Record<string, string>) || {}),
    };

    const token = this.getToken();
    if (token && !headers["Authorization"]) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    let response: Response;
    try {
      response = await fetch(url, {
        ...options,
        headers,
        credentials: "include",
      });
    } catch (err) {
      this.emitConnectivity(
        "offline",
        `Unable to reach JewelCore API (${apiBaseUrl})`,
      );
      throw err;
    }

    if (response.status >= 502 && response.status <= 504) {
      this.emitConnectivity(
        "error",
        `Upstream API unavailable (HTTP ${response.status})`,
      );
    } else {
      this.emitConnectivity("online");
    }

    // Intercept 401 Unauthorized for automatic silent token renewal
    if (
      response.status === 401 &&
      !isRetry &&
      !endpoint.includes("/auth/login") &&
      !endpoint.includes("/auth/refresh") &&
      !endpoint.includes("/auth/step-up") &&
      !endpoint.includes("/auth/persona-token") &&
      (this.getRefreshToken() || this.getToken())
    ) {
      const newToken = await this.refreshTokenSilently();
      if (newToken) {
        // Replay original request with refreshed token
        const retryHeaders = {
          ...headers,
          Authorization: `Bearer ${newToken}`,
        };
        return this.request<T>(
          endpoint,
          { ...options, headers: retryHeaders },
          true,
        );
      }
    }

    if (!response.ok) {
      let problem: ProblemDetails;
      try {
        problem = await response.json();
      } catch {
        problem = {
          title: response.statusText || "Request Failed",
          status: response.status,
          detail: `HTTP ${response.status} returned from server`,
        };
      }
      throw new ApiProblemError(problem);
    }

    if (response.status === 204) {
      return {} as T;
    }

    return response.json();
  }

  public get<T>(
    endpoint: string,
    headers?: Record<string, string>,
  ): Promise<T> {
    return this.request<T>(endpoint, { method: "GET", headers });
  }

  public post<T>(
    endpoint: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<T> {
    return this.request<T>(endpoint, {
      method: "POST",
      body: body ? JSON.stringify(body) : undefined,
      headers,
    });
  }

  public put<T>(
    endpoint: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<T> {
    return this.request<T>(endpoint, {
      method: "PUT",
      body: body ? JSON.stringify(body) : undefined,
      headers,
    });
  }

  public patch<T>(
    endpoint: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<T> {
    return this.request<T>(endpoint, {
      method: "PATCH",
      body: body ? JSON.stringify(body) : undefined,
      headers,
    });
  }

  public delete<T>(
    endpoint: string,
    headers?: Record<string, string>,
  ): Promise<T> {
    return this.request<T>(endpoint, { method: "DELETE", headers });
  }

  public async downloadFile(
    endpoint: string,
    fallbackFilename: string,
    options: RequestInit = {},
  ): Promise<void> {
    const apiBaseUrl = this.getApiBaseUrl();
    const url = endpoint.startsWith("http")
      ? endpoint
      : `${apiBaseUrl}${endpoint.startsWith("/") ? "" : "/"}${endpoint}`;

    const headers: Record<string, string> = {
      "x-store-id": this.getStoreId(),
      ...((options.headers as Record<string, string>) || {}),
    };

    const token = this.getToken();
    if (token && !headers["Authorization"]) {
      headers["Authorization"] = `Bearer ${token}`;
    }

    let response: Response;
    try {
      response = await fetch(url, {
        ...options,
        headers,
      });
    } catch (err) {
      this.emitConnectivity(
        "offline",
        `Unable to reach JewelCore API (${apiBaseUrl})`,
      );
      throw err;
    }

    if (!response.ok) {
      if (response.status >= 502 && response.status <= 504) {
        this.emitConnectivity(
          "error",
          `Upstream API unavailable (HTTP ${response.status})`,
        );
      }
      throw new Error(`Failed to download file: HTTP ${response.status}`);
    }

    this.emitConnectivity("online");

    const blob = await response.blob();
    const downloadUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = downloadUrl;
    link.download = fallbackFilename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(downloadUrl);
  }
}

export const api = new ApiClient();

if (typeof window !== "undefined") {
  (window as unknown as { api?: ApiClient }).api = api;
}
