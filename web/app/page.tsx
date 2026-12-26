"use client";

import { useEffect, useState } from "react";
import { api, type Profile } from "@/lib/api";
import AuthForm from "@/components/AuthForm";
import Chat from "@/components/Chat";

export default function Home() {
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<Profile | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const t = localStorage.getItem("twiggy_token");
    if (!t) {
      setReady(true);
      return;
    }
    api<Profile>("/api/me", t)
      .then((p) => {
        setToken(t);
        setMe(p);
      })
      .catch(() => localStorage.removeItem("twiggy_token"))
      .finally(() => setReady(true));
  }, []);

  function onAuth(t: string, p: Profile) {
    localStorage.setItem("twiggy_token", t);
    setToken(t);
    setMe(p);
  }

  function logout() {
    if (token) api("/api/auth/logout", token, { method: "POST" }).catch(() => {});
    localStorage.removeItem("twiggy_token");
    setToken(null);
    setMe(null);
  }

  if (!ready) {
    return (
      <div className="auth">
        <div className="muted small">Loading... (the free server can take up to a minute to wake up)</div>
      </div>
    );
  }
  if (!token || !me) return <AuthForm onAuth={onAuth} />;
  return <Chat token={token} me={me} onProfile={setMe} onLogout={logout} />;
}
