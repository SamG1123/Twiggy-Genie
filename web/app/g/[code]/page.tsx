"use client";

// shared group order link: log in, then add your own dishes to the host's cart
import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { api, rupees, type Group, type MenuDish, type Profile } from "@/lib/api";
import AuthForm from "@/components/AuthForm";

export default function GroupPage() {
  const { code } = useParams<{ code: string }>();
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<Profile | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const t = localStorage.getItem("twiggy_token");
    if (!t) return setReady(true);
    api<Profile>("/api/me", t)
      .then((p) => {
        setToken(t);
        setMe(p);
      })
      .catch(() => localStorage.removeItem("twiggy_token"))
      .finally(() => setReady(true));
  }, []);

  if (!ready) return null;
  if (!token || !me) {
    return (
      <AuthForm
        onAuth={(t, p) => {
          localStorage.setItem("twiggy_token", t);
          setToken(t);
          setMe(p);
        }}
      />
    );
  }
  return <GroupView code={code} token={token} me={me} />;
}

function GroupView({ code, token, me }: { code: string; token: string; me: Profile }) {
  const [group, setGroup] = useState<Group | null>(null);
  const [menu, setMenu] = useState<MenuDish[]>([]);
  const [hidden, setHidden] = useState(0);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Group>(`/api/groups/${code}`, token).then(setGroup).catch((e) => setErr(e.message));
  }, [code, token]);

  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load]);

  const rid = group?.restaurant?.id;
  useEffect(() => {
    if (!rid) return;
    // the menu endpoint already hides what *you* can't eat
    api<{ dishes: MenuDish[]; hidden_unsafe_count: number }>(`/api/restaurants/${rid}/menu`, token)
      .then((m) => {
        setMenu(m.dishes);
        setHidden(m.hidden_unsafe_count);
      })
      .catch((e) => setErr(e.message));
  }, [rid, token]);

  async function add(dishId: string) {
    setBusy(dishId);
    setErr("");
    try {
      setGroup(await api<Group>(`/api/groups/${code}/items`, token, { method: "POST", body: JSON.stringify({ dish_id: dishId, quantity: 1 }) }));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function remove(dishId: string) {
    try {
      setGroup(await api<Group>(`/api/groups/${code}/items/${dishId}`, token, { method: "DELETE" }));
    } catch (e: any) {
      setErr(e.message);
    }
  }

  if (!group) {
    return (
      <div className="group-page">
        <div className="brand"><span className="logo">twiggy</span> <span className="muted">group order</span></div>
        <div className={err ? "error" : "muted"}>{err || "loading..."}</div>
        <a className="link" href="/">go to genie</a>
      </div>
    );
  }

  return (
    <div className="group-page">
      <div className="brand"><span className="logo">twiggy</span> <span className="muted">group order</span></div>

      <div className="panel">
        <h3>{group.is_host ? "Your group order" : `${group.host.name}'s group order`}</h3>
        <div className="muted small">
          {group.restaurant ? group.restaurant.name : "no restaurant picked yet"} · delivering in {group.host.city} · you're adding as {me.name || me.email}
        </div>
        <div className="cart-items">
          {group.items.length === 0 && <div className="muted small">Nothing in it yet.</div>}
          {group.items.map((i) => (
            <div className="cart-item" key={i.dish_id}>
              <div>
                <div className={`veg-mark ${i.veg_type}`} />
                <span>{i.name} × {i.quantity}</span>
                <span className="added-by">{i.added_by}</span>
              </div>
              <div>
                {rupees(i.line_total)}{" "}
                {i.mine && <button className="link" onClick={() => remove(i.dish_id)}>remove</button>}
              </div>
            </div>
          ))}
        </div>
        <div className="line total"><span>Total (incl. delivery)</span><span>{rupees(group.total)}</span></div>
        {group.issues.map((x) => <div key={x} className="warn">{x}</div>)}
        <p className="muted small">{group.is_host ? "Ask Genie to place it when everyone's done." : `${group.host.name} places the order when everyone's added their stuff.`}</p>
      </div>

      {err && <div className="error">{err}</div>}

      <div className="panel">
        <h3>Add something</h3>
        {!group.restaurant ? (
          <div className="muted small">Waiting for {group.host.name} to pick a restaurant.</div>
        ) : (
          <>
            {hidden > 0 && <div className="muted small">{hidden} dishes hidden because of your diet or allergies.</div>}
            <div className="menu-list">
              {menu.map((d) => (
                <div className="cart-item" key={d.id}>
                  <div>
                    <div className={`veg-mark ${d.veg_type}`} />
                    <span>{d.name}</span>
                    <div className="muted small">{rupees(d.price)} · spice {d.spice_level}/5 · ★ {d.rating}</div>
                  </div>
                  <button className="ghost" disabled={busy === d.id} onClick={() => add(d.id)}>{busy === d.id ? "..." : "add"}</button>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
