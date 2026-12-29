import React from "react";

/**
 * Keeps one failed page from blanking the whole dashboard. The likely cause is
 * a tab opened before a deploy: it asks for page code the new build replaced,
 * and only a full reload picks up the new version.
 */
class PageBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Page failed to render:", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="panel" role="alert" style={{ maxWidth: 480, margin: "10vh auto", textAlign: "center" }}>
        <h1 className="dash-title">This page couldn't load</h1>
        <p>BlueChip may have been updated since you opened it. Reloading usually fixes this.</p>
        <button className="btn btn-grey" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}

export default PageBoundary;
