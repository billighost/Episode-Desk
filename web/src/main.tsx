import React from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/fraunces";
import "@fontsource-variable/fraunces/wght-italic.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./styles/firn.css";
import "./styles/upgrades.css";
import { App } from "./App";

const BOOT_MIN_MS = 420;
const BOOT_FADE_MS = 360;

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;

  // Only reload for an update when a worker was already controlling this page;
  // the very first install must not trigger a reload loop.
  let hadController = Boolean(navigator.serviceWorker.controller);
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloaded) {
      hadController = false;
      return;
    }
    reloaded = true;
    window.location.reload();
  });

  const register = () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        const activateWaiting = (worker: ServiceWorker | null) => {
          if (!worker) return;
          worker.postMessage({ type: "SKIP_WAITING" });
        };
        if (registration.waiting) {
          activateWaiting(registration.waiting);
        }
        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (
              installing.state === "installed" &&
              navigator.serviceWorker.controller
            ) {
              activateWaiting(installing);
            }
          });
        });
      })
      .catch(() => {});
  };

  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

const rootEl = document.getElementById("root");
const bootEl = document.getElementById("boot");
const bootStartedAt = performance.now();

if (rootEl) {
  // Keep the inline splash outside React's container so it can honor a
  // minimum display time and fade out instead of vanishing on first commit.
  if (bootEl && bootEl.parentElement === rootEl) {
    document.body.appendChild(bootEl);
  }
  createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
  if (bootEl) {
    const reducedMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    const fadeMs = reducedMotion ? 0 : BOOT_FADE_MS;
    window.requestAnimationFrame(() => {
      const wait = Math.max(0, BOOT_MIN_MS - (performance.now() - bootStartedAt));
      window.setTimeout(() => {
        bootEl.classList.add("is-leaving");
        window.setTimeout(() => bootEl.remove(), fadeMs);
      }, wait);
    });
  }
}

registerServiceWorker();
