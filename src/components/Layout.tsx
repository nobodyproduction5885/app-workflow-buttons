import React from "react";
import { Outlet, Link, useLocation } from "react-router-dom";
import "./Layout.css";

export function Layout(): React.JSX.Element {
  const location = useLocation();

  const isActive = (path: string): boolean => {
    if (path === "/") {
      return location.pathname === "/";
    }
    return location.pathname.startsWith(path);
  };

  return (
    <div className="layout-shell">
      <header className="layout-header">
        <nav className="layout-nav">
          <h1 className="layout-title">Workflow Buttons</h1>
          <Link
            to="/"
            className={`layout-link ${isActive("/") ? "layout-link--active" : ""}`}
          >
            Buttons
          </Link>
          <Link
            to="/workflows"
            className={`layout-link ${isActive("/workflows") ? "layout-link--active" : ""}`}
          >
            Workflows
          </Link>
          <Link
            to="/collections"
            className={`layout-link ${isActive("/collections") ? "layout-link--active" : ""}`}
          >
            Collections
          </Link>
          <Link
            to="/settings"
            className={`layout-link ${isActive("/settings") ? "layout-link--active" : ""}`}
          >
            Settings
          </Link>
          <Link to="/history" className={`layout-link ${isActive("/history") ? "layout-link--active" : ""}`}>History</Link>
        </nav>
      </header>
      <main className="layout-main">
        <Outlet />
      </main>
    </div>
  );
}
