import { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";

import TopBar from "./TopBar";
import Dashboard from "./Dashboard";
import { PricesProvider } from "./PricesContext";
import { API_URL, LOGIN_URL } from "../config";

const Home = () => {
  // "unreachable" is not "signed out": sending someone to a login form that
  // cannot work either would look like they had lost their session.
  const [session, setSession] = useState<"checking" | "active" | "unreachable">("checking");
  const user = useRef<string | null>(null);
  const mounted = useRef(true);

  // Auth lives entirely in an httpOnly cookie the browser sends automatically.
  // We never see the token in JS and it is never in the URL — we just ask the
  // backend "is this cookie still valid?" and render the dashboard only once
  // it says yes. How the cookie is scoped is the deployment's business: see
  // COOKIE_SAMESITE in render.yaml.
  const check = useCallback(() => {
    axios
      .post(`${API_URL}/`, {}, { withCredentials: true })
      .then(({ data }) => {
        if (!mounted.current) return;
        if (!data.status) {
          window.location.href = LOGIN_URL; // no / invalid session
          return;
        }
        // Another tab signed in as someone else and the cookie is shared, so
        // everything on this page belongs to the previous account.
        if (user.current !== null && user.current !== data.user) {
          window.location.reload();
          return;
        }
        user.current = data.user ?? null;
        setSession("active");
      })
      .catch(() => {
        // A dashboard that is already open stays open through a blip.
        if (mounted.current) setSession((s) => (s === "active" ? s : "unreachable"));
      });
  }, []);

  useEffect(() => {
    mounted.current = true;
    check();
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [check]);

  if (session === "unreachable") {
    return (
      <main className="panel" role="alert" style={{ maxWidth: 480, margin: "15vh auto", textAlign: "center" }}>
        <h1 className="dash-title">BlueChip can't be reached</h1>
        <p>The server isn't answering right now. You haven't been signed out.</p>
        <button className="btn btn-grey" onClick={() => { setSession("checking"); check(); }}>
          Try again
        </button>
      </main>
    );
  }
  if (session !== "active") return null; // brief blank while the check runs

  return (
    <PricesProvider>
      <TopBar />
      <Dashboard />
    </PricesProvider>
  );
};

export default Home;
