import React from "react";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { ButtonListPage } from "./pages/ButtonListPage";
import { WorkflowEditorPage } from "./pages/WorkflowEditorPage";
import { CollectionsPage } from "./pages/CollectionsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { HistoryPage } from "./pages/HistoryPage";
import ErrorBoundary from "./components/ErrorBoundary";
import { ToastProvider } from "./components/Toast";
import { ThemeProvider } from "./components/ThemeProvider";
import { ActiveExecutionControl } from "./components/ActiveExecutionControl";
import { useWorkflowButtonsRuntime } from "./lib/runtime/useWorkflowButtonsRuntime";

/**
 * Root application component for Workflow Buttons.
 *
 * Routes:
 * - `/` - Button list and palette (default)
 * - `/workflows` - Workflow editor with graph view
 * - `/collections` - Button collections management
 * - `/settings` - Application settings
 */
export function App(): React.JSX.Element {
  useWorkflowButtonsRuntime();

  return (
    <ThemeProvider>
      <ToastProvider>
        <BrowserRouter>
          <ErrorBoundary>
            <ActiveExecutionControl />
            <Routes>
              <Route element={<Layout />}>
                <Route index element={<ButtonListPage />} />
                <Route path="workflows" element={<WorkflowEditorPage />} />
                <Route path="collections" element={<CollectionsPage />} />
                <Route path="settings" element={<SettingsPage />} />
                <Route path="history" element={<HistoryPage />} />
              </Route>
            </Routes>
          </ErrorBoundary>
        </BrowserRouter>
      </ToastProvider>
    </ThemeProvider>
  );
}
