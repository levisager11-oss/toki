import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { AuthProvider } from "./lib/auth";
import { I18nProvider } from "./lib/i18n";
import { reloadOnce } from "./lib/reload";
import { listenForInstall } from "./lib/install";
import { applySeason } from "./lib/season";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./styles.css";

// A file of an older Toki version couldn't be loaded (Vite reports this): load the new version.
window.addEventListener("vite:preloadError", (e) => {
  if (reloadOnce()) e.preventDefault();
});

// The browser's own "install Toki" question can come right away: keep it for the install popup.
listenForInstall();

// The colors of the holiday season, before anything is drawn.
applySeason();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <I18nProvider>
        <ErrorBoundary>
          <AuthProvider>
            <App />
          </AuthProvider>
        </ErrorBoundary>
      </I18nProvider>
    </BrowserRouter>
  </StrictMode>,
);
