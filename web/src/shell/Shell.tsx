import { Button } from "@ui-sdk/react/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@ui-sdk/react/command";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { Toast, ToastClose, ToastDescription, ToastRegion, ToastTitle, toast } from "@ui-sdk/react/toast";
import { Copy, FileText, FolderKanban, KeyRound, LayoutDashboard, ListChecks, LogOut, Map as MapIcon, Menu as MenuIcon, Moon, Paperclip, ScrollText, Search, ShieldCheck, Sun, Trash2, Users } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import markUrl from "../assets/brain-mark.svg";
import { api, type Me, type SearchHit } from "../api";
import { Callout, errorText, ShellContext, useApi } from "../ui";

const MAIN = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/projects", label: "Projects", icon: FolderKanban },
  { to: "/todos", label: "Todos", icon: ListChecks },
  { to: "/roadmaps", label: "Roadmaps", icon: MapIcon },
  { to: "/notes", label: "Notes", icon: FileText },
  { to: "/files", label: "Files", icon: Paperclip },
];

function adminLinks(me: Me) {
  const owner = me.role === "owner", manager = me.role !== "member";
  return [
    manager && { to: "/people", label: "People", icon: Users },
    manager && me.secrets && { to: "/secrets", label: "Secrets", icon: ShieldCheck },
    owner && { to: "/keys", label: "Keys", icon: KeyRound },
    manager && { to: "/log", label: "Log", icon: ScrollText },
    owner && { to: "/trash", label: "Trash", icon: Trash2 },
  ].filter((x): x is { to: string; label: string; icon: typeof Users } => !!x);
}

function useMedia(query: string) {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query), f = () => setOn(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, [query]);
  return on;
}

type Theme = "light" | "dark";
const currentTheme = (): Theme => {
  const set = document.documentElement.dataset.theme;
  return set === "dark" || set === "light" ? set : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
};

function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(() => {
    try { const s = localStorage.getItem("brain-theme"); if (s === "light" || s === "dark") document.documentElement.dataset.theme = s; } catch { /* storage can be blocked */ }
    return currentTheme();
  });
  return (
    <SegmentedControl className="theme" aria-label="Theme" value={theme} onValueChange={(v) => {
      if (v !== "light" && v !== "dark") return;
      setTheme(v);
      document.documentElement.dataset.theme = v;
      try { localStorage.setItem("brain-theme", v); } catch { /* storage can be blocked */ }
    }}>
      <SegmentedControlItem value="light" aria-label="Light"><Sun size={14} /></SegmentedControlItem>
      <SegmentedControlItem value="dark" aria-label="Dark"><Moon size={14} /></SegmentedControlItem>
    </SegmentedControl>
  );
}

function Sidebar({ me, openPalette, drawer }: { me: Me; openPalette: () => void; drawer?: boolean }) {
  const admin = adminLinks(me);
  const link = (l: { to: string; label: string; icon: typeof Users; end?: boolean }) => (
    <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => `nl${isActive ? " on" : ""}`}><l.icon size={17} aria-hidden="true" />{l.label}</NavLink>
  );
  return (
    <aside className={`side${drawer ? " side-drawer" : ""}`}>
      <div className="brand"><img className="logo" src={markUrl} alt="" width="26" height="26" />brain<span className="tag" style={{ marginLeft: "auto" }}>{me.role}</span></div>
      <button type="button" className="search" onClick={openPalette}><Search size={15} aria-hidden="true" />Search everything<kbd>Ctrl K</kbd></button>
      <nav aria-label="Main" style={{ display: "contents" }}>
        {MAIN.map(link)}
        {admin.length > 0 && <div className="sec">Admin</div>}
        {admin.map(link)}
      </nav>
      <div className="me">
        <Menu onAction={async (v) => {
          if (v !== "signout") return;
          try { await api.post("logout"); location.assign("/dashboard/login"); } catch (e) { toast.error("Could not sign out", { description: errorText(e) }); }
        }}>
          <MenuTrigger className="me-btn" aria-label={`${me.name}, account menu`}>
            <div className="av" aria-hidden="true">{me.name.slice(0, 1).toUpperCase()}</div>
            <div style={{ minWidth: 0 }}><div className="me-name">{me.name}</div><div className="me-role">{me.role}</div></div>
          </MenuTrigger>
          <MenuContent><MenuItem value="signout"><LogOut size={14} aria-hidden="true" /> Sign out</MenuItem></MenuContent>
        </Menu>
        <ThemeToggle />
      </div>
    </aside>
  );
}

function hitPath(h: SearchHit): string {
  if (h.kind === "project") return `/projects/${h.key}`;
  if (h.kind === "todo") return `/projects/${h.project ?? "-"}?tab=todos`;
  return h.id === null ? `/projects/${h.project ?? "-"}` : `/entry/${h.kind}s/${h.id}`;
}

function Palette({ me, open, setOpen }: { me: Me; open: boolean; setOpen: (v: boolean) => void }) {
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const term = q.trim();
    if (!open || !term) { setHits([]); setBusy(false); return; }
    setBusy(true);
    const ac = new AbortController();
    const timer = setTimeout(() => {
      api.get<{ results: SearchHit[] }>(`search?q=${encodeURIComponent(term)}`, ac.signal)
        .then((r) => { setHits(r.results); setBusy(false); })
        .catch((e) => { if (!ac.signal.aborted) { setBusy(false); toast.error("Search failed", { description: errorText(e) }); } });
    }, 200);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [q, open]);
  const pages = [...MAIN, ...adminLinks(me)].filter((p) => p.label.toLowerCase().includes(q.trim().toLowerCase()));
  const go = (value: string) => {
    setOpen(false);
    setQ("");
    if (value.startsWith("page:")) nav(value.slice(5));
    else { const h = hits[Number(value.slice(4))]; if (h) nav(hitPath(h)); }
  };
  const label = { note: "note", project: "project", todo: "todo", file: "file" };
  return (
    <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setQ(""); }}>
      <DialogBackdrop />
      <DialogContent className="palette">
        <DialogTitle className="sr-only">Search</DialogTitle>
        <Command filter={false} query={q} onQueryChange={setQ} onAction={go}>
          <div className="pal-row"><Search size={16} aria-hidden="true" /><CommandInput aria-label="Search everything" placeholder="Search notes, todos, projects, files or jump to a page" /></div>
          <CommandEmpty>{busy ? "Searching..." : q.trim() ? `Nothing found for "${q.trim()}".` : "Type to search."}</CommandEmpty>
          <CommandList style={{ maxHeight: "50vh", padding: 6 }}>
            {pages.map((p) => <CommandItem key={p.to} value={`page:${p.to}`} label={p.label}><div className="pal-item"><p.icon size={15} aria-hidden="true" /><span>{p.label}</span><small>page</small></div></CommandItem>)}
            {hits.map((h, i) => (
              <CommandItem key={i} value={`hit:${i}`} label={h.title}>
                <div className="pal-item"><Search size={15} aria-hidden="true" /><span>{h.title}{h.kind === "todo" && h.excerpt ? ` ${h.excerpt}` : h.excerpt && h.kind !== "todo" ? ` - ${h.excerpt.replace(/\s+/g, " ").slice(0, 70)}` : ""}</span><small>{label[h.kind]}{h.project ? ` · ${h.project}` : ""}</small></div>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

function copy(text: string) {
  navigator.clipboard.writeText(text).then(() => toast.success("Copied"), () => toast.error("Copy failed", { description: "Select the text and copy it by hand." }));
}

function ConnectDialog({ me, open, setOpen }: { me: Me; open: boolean; setOpen: (v: boolean) => void }) {
  const address = `${me.publicUrl}/mcp`;
  const cmd = `claude mcp add --transport http --scope user brain ${address}`;
  const row = (label: string, value: string) => (
    <div>
      <div className="lbl">{label}</div>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <code className="mono" style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", background: "var(--sunk)", border: "1px solid var(--line)", borderRadius: 8, padding: "8px 10px", fontSize: 12.5 }}>{value}</code>
        <Button aria-label={`Copy ${label}`} onClick={() => copy(value)}><Copy size={14} /></Button>
      </div>
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogBackdrop />
      <DialogContent style={{ width: "min(560px, calc(100vw - 24px))" }}>
        <DialogTitle>Connect to {me.brain}</DialogTitle>
        <DialogDescription>Add this brain to Claude as a connector. You sign in once in the browser.</DialogDescription>
        {row("MCP address (claude.ai, Claude Desktop)", address)}
        {row("Claude Code", cmd)}
        <div className="dlg-actions"><DialogClose render={<Button />}>Close</DialogClose></div>
      </DialogContent>
    </Dialog>
  );
}

export function Shell() {
  const meQ = useApi<Me>("me");
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [palette, setPalette] = useState(false);
  const [connect, setConnect] = useState(false);
  const [menu, setMenu] = useState(false);
  const narrow = useMedia("(max-width: 900px)");
  const loc = useLocation();
  useEffect(() => setMenu(false), [loc.pathname]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette(true); } };
    addEventListener("keydown", f);
    return () => removeEventListener("keydown", f);
  }, []);

  const me = meQ.data;
  let body: ReactNode = null;
  if (meQ.error) body = <div className="content"><Callout kind="bad">{meQ.error}</Callout></div>;
  else if (me) body = <Outlet />;
  return (
    <div className="app">
      {me && !narrow && <Sidebar me={me} openPalette={() => setPalette(true)} />}
      {!me && !narrow && <aside className="side" />}
      <main className="main">
        <div className="top">
          {narrow && me && (
            <Drawer open={menu} onOpenChange={setMenu} side="left">
              <Button className="menu-btn" aria-label="Open menu" onClick={() => setMenu(true)}><MenuIcon size={16} /></Button>
              <DrawerBackdrop />
              <DrawerContent className="nav-drawer">
                <DrawerTitle className="sr-only">Menu</DrawerTitle>
                <Sidebar me={me} drawer openPalette={() => { setMenu(false); setPalette(true); }} />
              </DrawerContent>
            </Drawer>
          )}
          <div className="topslot" ref={setSlot} />
        </div>
        {me ? <ShellContext value={{ me, slot, openConnect: () => setConnect(true) }}>{body}</ShellContext> : body}
      </main>
      {me && <Palette me={me} open={palette} setOpen={setPalette} />}
      {me && <ConnectDialog me={me} open={connect} setOpen={setConnect} />}
      <ToastRegion side="bottom" align="end">
        {() => <Toast><ToastTitle /><ToastDescription /><ToastClose aria-label="Dismiss" /></Toast>}
      </ToastRegion>
    </div>
  );
}
