import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "@nobodyworld/ui-react/styles.css";
import "./styles.css";
import { initializeExecutionHistory } from "./lib/storage/execution-history";
import { StorageOwnershipError } from "./lib/runtime/storage-runtime";

const container = document.getElementById("root");
if (!container) throw new Error("Root container not found");
const root = createRoot(container);

function showFatalError(ownership = false): void {
  const panel = document.createElement("section");
  panel.setAttribute("role", "alert");
  panel.style.padding = "2rem";
  const heading = document.createElement("h1");
  heading.textContent = ownership ? "Storage is unavailable" : "Application error";
  const message = document.createElement("p");
  message.textContent = ownership
    ? "Close the other Workflow Buttons instance or tab, then reopen this page. Exclusive storage ownership is required."
    : "The operation could not be completed. No private error details are shown. Reopen the application to inspect the saved run status.";
  panel.append(heading, message);
  container!.replaceChildren(panel);
}

window.addEventListener("error", () => showFatalError());
window.addEventListener("unhandledrejection", () => showFatalError());

void initializeExecutionHistory().then(() => {
  root.render(<React.StrictMode><App /></React.StrictMode>);
}).catch((error: unknown) => showFatalError(error instanceof StorageOwnershipError));
