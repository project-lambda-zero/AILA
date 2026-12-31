import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import App from "./App";
import { startAuthentication } from "./authBootstrap";
import { TooltipProvider } from "./components/ui/tooltip";
import { loadTheme } from "./theme";
import "./styles/globals.css";

// Apply the persisted theme before first paint so the console loads styled.
loadTheme();

// The access token is held in memory only. Startup completes OIDC callbacks or
// restores through the refresh cookie unless an explicit server sign-out is unconfirmed.
startAuthentication();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5000 },
  },
});

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <App />
        </TooltipProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
