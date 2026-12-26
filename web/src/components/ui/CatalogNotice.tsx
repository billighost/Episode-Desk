import React, { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, RefreshCw } from "lucide-react";
import type { CatalogIssue } from "../../types/anime";

interface CatalogNoticeProps {
  issue: CatalogIssue;
  /** Shown when the failure is a plain outage, not a browser problem. */
  title?: string;
  onRefresh: () => void;
  onLaunchBrave: () => void;
  onFocusVerification: () => void;
  retryLabel?: string;
  /** Upgrade #60: status fetcher for the auto-connect watcher. */
  fetchStatus?: (autoConnect?: boolean) => Promise<{ connected?: boolean; inspectUrl?: string } | null>;
}

// Only these codes genuinely require the browser. Anything else is an outage we
// should describe as one — blaming Brave for a 500 is what made tab switching
// feel broken.
const BROWSER_CODES = new Set(["BRAVE_SESSION_UNAVAILABLE"]);

export const CatalogNotice: React.FC<CatalogNoticeProps> = ({
  issue,
  title,
  onRefresh,
  onLaunchBrave,
  onFocusVerification,
  retryLabel = "Try again",
  fetchStatus,
}) => {
  const needsBrowser = BROWSER_CODES.has(issue.code);
  const needsVerification = issue.code === "VERIFICATION_REQUIRED";
  const [copied, setCopied] = useState(false);
  const [inspectUrl, setInspectUrl] = useState("brave://inspect/#remote-debugging");

  // Upgrade #60: copy the browser's inspect URL in one click (browsers refuse
  // to navigate to brave:// from http:// pages).
  const copyInspectUrl = async () => {
    try {
      await navigator.clipboard.writeText(inspectUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {}
  };

  // Upgrade #60: while the Connect screen is showing, poll the browser status
  // every 2s so the catalogue opens automatically the moment the user flips
  // the remote-debugging switch in their browser.
  useEffect(() => {
    if (!needsBrowser || !fetchStatus) return;
    let alive = true;
    let timer: number | undefined;
    const tick = async () => {
      const status = await fetchStatus(true);
      if (!alive) return;
      if (status?.inspectUrl) setInspectUrl(status.inspectUrl);
      if (status?.connected) {
        onRefresh();
        return;
      }
      timer = window.setTimeout(tick, 2000);
    };
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsBrowser, fetchStatus]);
  const heading =
    title ??
    (needsBrowser
      ? "Connect a browser to browse"
      : needsVerification
        ? "Verify in the browser to continue"
        : "Catalogue is temporarily unavailable");

  return (
    <div
      className="notice-slab"
      role="status"
      data-crack-surface="plaque"
      data-refract-lens="card"
      data-refract-only="glass"
    >
      <h3>{heading}</h3>
      <p>{issue.message}</p>
      <div className="notice-slab-actions">
        {needsVerification && (
          <button
            type="button"
            className="firn-btn-ghost"
            data-elastic="1"
            onClick={onFocusVerification}
          >
            <ExternalLink size={14} />
            Bring verification tab to front
          </button>
        )}
        {needsBrowser && (
          <>
            <button type="button" className="firn-btn-ghost" data-elastic="1" onClick={onLaunchBrave}>
              <ExternalLink size={14} />
              Launch browser
            </button>
            {/* Upgrade #60: 1-click copy of the inspect URL + auto-connect. */}
            <button type="button" className="firn-btn-ghost" data-elastic="1" onClick={copyInspectUrl}>
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? "Copied" : "Copy inspect URL"}
            </button>
          </>
        )}
        <button type="button" className="firn-btn-primary" data-elastic="1" data-refract-lens="pill" onClick={onRefresh}>
          <RefreshCw size={15} />
          {retryLabel}
        </button>
      </div>
    </div>
  );
};
