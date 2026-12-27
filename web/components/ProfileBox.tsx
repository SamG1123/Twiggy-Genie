"use client";

import { useState } from "react";
import { api, rupees, type Profile } from "@/lib/api";
import { ALLERGENS, CITIES, DIETS } from "./AuthForm";

export default function ProfileBox({ token, me, onProfile }: { token: string; me: Profile; onProfile: (p: Profile) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(me);

  async function save() {
    try {
      const p = await api<Profile>("/api/me", token, {
        method: "PATCH",
        body: JSON.stringify({ diet: draft.diet, allergens: draft.allergens, budget: draft.budget, address: draft.address ?? undefined, ...(draft.city !== me.city ? { city: draft.city } : {}) }),
      });
      onProfile(p);
      setEditing(false);
    } catch (e: any) {
      alert(e.message);
    }
  }

  if (!editing) {
    return (
      <div className="panel">
        <h3>
          You <button className="link small" onClick={() => { setDraft(me); setEditing(true); }}>edit</button>
        </h3>
        <div className="chips">
          <span className="chip on">{DIETS.find((d) => d.value === me.diet)?.label}</span>
          {me.allergens.map((a) => <span key={a} className="chip warn-chip">no {a.replace("_", " ")}</span>)}
          <span className="chip">budget {rupees(me.budget)}</span>
          <span className="chip">{me.city}</span>
        </div>
        {me.address && <div className="muted small">{me.address}</div>}
      </div>
    );
  }

  return (
    <div className="panel">
      <h3>Edit profile</h3>
      <label>
        Diet
        <select value={draft.diet} onChange={(e) => setDraft({ ...draft, diet: e.target.value as Profile["diet"] })}>
          {DIETS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
        </select>
      </label>
      <div className="field-label">Allergies</div>
      <div className="chips">
        {ALLERGENS.map((a) => (
          <button
            key={a}
            className={`chip ${draft.allergens.includes(a) ? "on" : ""}`}
            onClick={() => setDraft({ ...draft, allergens: draft.allergens.includes(a) ? draft.allergens.filter((x) => x !== a) : [...draft.allergens, a] })}
          >
            {a.replace("_", " ")}
          </button>
        ))}
      </div>
      <label>
        Budget (₹)
        <input type="number" value={draft.budget} onChange={(e) => setDraft({ ...draft, budget: Number(e.target.value) })} />
      </label>
      <label>
        City
        <select value={draft.city} onChange={(e) => setDraft({ ...draft, city: e.target.value })}>
          {CITIES.map((c) => <option key={c}>{c}</option>)}
        </select>
      </label>
      {draft.city !== me.city && <div className="muted small">Changing city empties your cart.</div>}
      <label>
        Address
        <input value={draft.address ?? ""} onChange={(e) => setDraft({ ...draft, address: e.target.value })} />
      </label>
      <div className="card-actions">
        <button className="primary" onClick={save}>Save</button>
        <button className="ghost" onClick={() => setEditing(false)}>Cancel</button>
      </div>
    </div>
  );
}
