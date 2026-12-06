"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, RefreshCw, WifiOff } from "lucide-react";
import { TopHeader } from "./TopHeader";
import { Sidebar } from "./Sidebar";
import { QuickLockModal } from "./QuickLockModal";
import { RouteGuard } from "../auth/RouteGuard";
import { useInactivityLock } from "@/hooks/useInactivityLock";
import { useAuth } from "@/context/AuthContext";
import {
  api,
  type ApiConnectivityEventDetail,
  type ApiConnectivityStatus,
  isStrictApiMode,
} from "@/lib/api";

export function AppShell({ children }: { children: React.ReactNode }) {
  const { isAuthenticated } = useAuth();
  const { isLocked, lockTerminal, unlockTerminal } = useInactivityLock({
    timeoutMs: 5 * 60 * 1000,
    enabled: isAuthenticated,
  });
  const [privacyMode, setPrivacyMode] = useState(false);
  const [connectivity, setConnectivity] = useState<{
    status: ApiConnectivityStatus;
    detail?: string;
  }>(() => api.getConnectivity());
  const [browserOffline, setBrowserOffline] = useState(false);
  const [retryingApi, setRetryingApi] = useState(false);
  const strictMode = isStrictApiMode();

  useEffect(() => {
    if (typeof window === "undefined") return;
    setBrowserOffline(!navigator.onLine);
    setConnectivity(api.getConnectivity());

    const handleApiConnectivity = (event: Event) => {
      const customEvent = event as CustomEvent<ApiConnectivityEventDetail>;
      if (customEvent.detail) {
        setConnectivity({
          status: customEvent.detail.status,
          detail: customEvent.detail.detail,
        });
      }
    };

    const handleOffline = () => setBrowserOffline(true);
    const handleOnline = () => setBrowserOffline(false);

    window.addEventListener("jewelcore:api-connectivity", handleApiConnectivity);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener(
        "jewelcore:api-connectivity",
        handleApiConnectivity,
      );
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, []);

  const showConnectivityBanner =
    browserOffline || (strictMode && connectivity.status !== "online");

  const handleRetryConnectivity = async () => {
    setRetryingApi(true);
    try {
      await api.get("/health");
      setConnectivity({ status: "online" });
    } catch {
      // Event listener updates connectivity details automatically
    } finally {
      setRetryingApi(false);
    }
  };

  // If unauthenticated, render bare RouteGuard to handle redirection to /login cleanly without flashing shell
  if (!isAuthenticated) {
    return <RouteGuard>{children}</RouteGuard>;
  }

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-background text-foreground font-sans">
      <TopHeader
        privacyMode={privacyMode}
        onTogglePrivacy={() => setPrivacyMode(!privacyMode)}
        onLockClick={lockTerminal}
      />

      {showConnectivityBanner && (
        <div
          role="alert"
          data-testid="strict-api-banner"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 bg-status-rose/10 border-b border-status-rose/30 text-xs font-mono"
        >
          <div className="flex items-center gap-2 text-foreground">
            {browserOffline || connectivity.status === "offline" ? (
              <WifiOff className="w-3.5 h-3.5 text-status-rose shrink-0" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 text-status-amber shrink-0" />
            )}
            <span className="font-semibold text-status-rose">
              {browserOffline
                ? "WORKSTATION OFFLINE"
                : "API CONNECTION REQUIRED"}
            </span>
            <span className="text-muted-foreground">
              {browserOffline
                ? "Network link lost. Strict mode prevents unverified local fallbacks."
                : connectivity.detail ||
                  `Cannot reach backend API at ${api.getApiBaseUrl()}.`}
            </span>
          </div>
          <button
            type="button"
            onClick={handleRetryConnectivity}
            disabled={retryingApi}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-status-rose/40 bg-surface-card hover:bg-surface-elevated text-foreground text-[11px] font-medium transition-colors disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3 h-3 ${retryingApi ? "animate-spin" : ""}`}
            />
            {retryingApi ? "Checking..." : "Retry Connection"}
          </button>
        </div>
      )}

      <div
        data-testid="workspace-shell"
        className={`flex flex-1 overflow-hidden transition-all duration-300 ${
          isLocked ? "filter blur-md select-none pointer-events-none" : ""
        }`}
        aria-hidden={isLocked}
      >
        <Sidebar />
        <main className="flex-1 overflow-y-auto bg-obsidian-deep p-4 sm:p-6">
          <RouteGuard>{children}</RouteGuard>
        </main>
      </div>

      <QuickLockModal isOpen={isLocked} onUnlock={unlockTerminal} />
    </div>
  );
}
