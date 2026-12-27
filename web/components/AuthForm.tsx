"use client";

import { useEffect, useState } from "react";
import { api, type Profile } from "@/lib/api";

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
export const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"];
export const DIETS = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-veg" },
];

type Props = { onAuth: (token: string, me: Profile) => void };

export default function AuthForm({ onAuth }: Props) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
    city: "Bengaluru",
    address: "",
    diet: "veg",
    allergens: [] as string[],
    budget: 500,
  });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);

  // the api is on a free host that sleeps; the first request can take ~a minute
  useEffect(() => {
    if (!busy) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(t);
  }, [busy]);

  const set = (k: string, v: unknown) => setForm((f) => ({ ...f, [k]: v }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const body =
        mode === "login"
          ? { email: form.email, password: form.password }
          : { ...form, name: form.name || undefined, address: form.address || undefined };
      const res = await api<{ token: string; user: Profile }>(`/api/auth/${mode}`, null, { method: "POST", body: JSON.stringify(body) });
      onAuth(res.token, res.user);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  // throwaway account, handy for demos
  async function demo() {
    setBusy(true);
    setErr("");
    try {
      const { token } = await api<{ token: string }>("/api/eval/token", null, {
        method: "POST",
        body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
      });
      const me = await api<Profile>("/api/me", token);
      onAuth(token, me);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <div className="auth-card">
        <div className="brand">
          <span className="logo">twiggy</span> <span className="muted">genie</span>
        </div>
        <p className="muted small">Tell it what you're craving. It handles the rest (and asks before ordering).</p>

        <div className="tabs">
          <button className={mode === "login" ? "active" : ""} onClick={() => setMode("login")}>Log in</button>
          <button className={mode === "signup" ? "active" : ""} onClick={() => setMode("signup")}>Sign up</button>
        </div>

        <form onSubmit={submit}>
          {mode === "signup" && (
            <label>
              Name
              <input value={form.name} onChange={(e) => set("name", e.target.value)} />
            </label>
          )}
          <label>
            Email
            <input type="email" required value={form.email} onChange={(e) => set("email", e.target.value)} />
          </label>
          <label>
            Password
            <input type="password" required minLength={mode === "signup" ? 8 : 1} value={form.password} onChange={(e) => set("password", e.target.value)} />
          </label>

          {mode === "signup" && (
            <>
              <div className="row">
                <label>
                  City
                  <select value={form.city} onChange={(e) => set("city", e.target.value)}>
                    {CITIES.map((c) => <option key={c}>{c}</option>)}
                  </select>
                </label>
                <label>
                  Budget (₹)
                  <input type="number" min={50} value={form.budget} onChange={(e) => set("budget", Number(e.target.value))} />
                </label>
              </div>
              <label>
                Address
                <input value={form.address} placeholder="Flat, street, area" onChange={(e) => set("address", e.target.value)} />
              </label>
              <label>
                Diet
                <select value={form.diet} onChange={(e) => set("diet", e.target.value)}>
                  {DIETS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
                </select>
              </label>
              <div className="field-label">Allergies</div>
              <div className="chips">
                {ALLERGENS.map((a) => (
                  <button
                    type="button"
                    key={a}
                    className={`chip ${form.allergens.includes(a) ? "on" : ""}`}
                    onClick={() => set("allergens", form.allergens.includes(a) ? form.allergens.filter((x) => x !== a) : [...form.allergens, a])}
                  >
                    {a.replace("_", " ")}
                  </button>
                ))}
              </div>
            </>
          )}

          {err && <div className="error">{err}</div>}
          <button className="primary" disabled={busy}>{mode === "login" ? "Log in" : "Create account"}</button>
        </form>

        <button className="link" onClick={demo} disabled={busy}>or try a demo account (veg, peanut allergy, Bengaluru)</button>
        {slow && <div className="muted small">Waking the server up (free hosting, can take up to a minute)...</div>}
        <div className="muted small">shared demo login: demo@twiggy.app / twiggy123</div>
      </div>
    </div>
  );
}
