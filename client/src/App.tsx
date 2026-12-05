import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { io, type Socket } from "socket.io-client";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, LockKeyhole, LogOut, Plus, RefreshCw, ShieldCheck, Spade, Users } from "lucide-react";
import type { ClientToServerEvents, CreateRoomPayload, JoinRoomPayload, PublicRoom, RoomView, ServerToClientEvents } from "./types";
import { GameTable } from "./GameTable";

type Session = { accessToken: string; user: { id: string; nickname: string; email: string } };
type GameSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

async function refreshSession(): Promise<Session | null> {
  const response = await fetch("/api/auth/refresh", { method: "POST", credentials: "include" });
  return response.ok ? response.json() as Promise<Session> : null;
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [socket, setSocket] = useState<GameSocket | null>(null);
  const [rooms, setRooms] = useState<PublicRoom[]>([]);
  const [room, setRoom] = useState<RoomView | null>(null);
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState("");
  const inviteAttempted = useRef(false);

  useEffect(() => {
    void refreshSession().then(setSession).catch(() => setSession(null)).finally(() => setSessionLoading(false));
  }, []);

  useEffect(() => {
    if (!session) { setSocket(null); setConnected(false); return; }
    const current = io(undefined, {
      path: "/socket.io", withCredentials: true, auth: { accessToken: session.accessToken },
      reconnection: true, reconnectionDelayMax: 4000,
    }) as unknown as GameSocket;
    setSocket(current);
    let refreshing = false;
    current.on("connect", () => {
      setConnected(true);
      current.emit("lobby:watch");
    });
    current.on("disconnect", () => setConnected(false));
    current.on("lobby:list", setRooms);
    current.on("room:view", (nextRoom) => { setRoom(nextRoom); setNotice(""); });
    current.on("room:closed", (reason) => { setRoom(null); setNotice(reason); });
    current.on("connect_error", async (error) => {
      setConnected(false);
      if (!refreshing && /sessão|expirada/i.test(error.message)) {
        refreshing = true;
        const fresh = await refreshSession().catch(() => null);
        if (fresh) setSession(fresh);
        else setSession(null);
      }
    });
    return () => { current.disconnect(); };
  }, [session?.accessToken]);

  useEffect(() => {
    if (!socket || room || inviteAttempted.current) return;
    const params = new URLSearchParams(window.location.search);
    const roomId = params.get("room");
    const inviteToken = params.get("invite");
    if (!roomId || !inviteToken) return;
    inviteAttempted.current = true;
    socket.emit("room:join", { roomId, inviteToken }, (result) => {
      if (result.ok) {
        window.history.replaceState({}, "", window.location.pathname);
        setNotice("Convite aceito. Boa partida!");
      } else setNotice(result.error);
    });
  }, [socket, room]);

  const logout = useCallback(async () => {
    await fetch("/api/auth/logout", { method: "POST", credentials: "include" }).catch(() => undefined);
    setRoom(null);
    setSession(null);
  }, []);

  const onSession = useCallback((next: Session) => {
    setRoom(null);
    setSession(next);
    inviteAttempted.current = false;
  }, []);

  if (sessionLoading) return <div className="boot-screen"><div className="brand-mark"><Spade size={20} /></div><span>Preparando a mesa…</span></div>;
  if (!session) return <AuthScreen onSession={onSession} />;

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="wordmark" href="/" onClick={(event) => { event.preventDefault(); if (!room) window.scrollTo({ top: 0, behavior: "smooth" }); }}>
          <span className="brand-mark"><Spade size={18} fill="currentColor" /></span><span>baralho<span className="wordmark-dot">.</span></span>
        </a>
        <div className="topbar-right">
          <span className={`connection ${connected ? "is-online" : ""}`}><i />{connected ? "Conectado" : "Reconectando"}</span>
          <span className="top-divider" />
          <div className="profile-chip"><span className="avatar avatar-small">{session.user.nickname.slice(0, 1).toUpperCase()}</span><span>{session.user.nickname}</span></div>
          <button className="icon-button" onClick={() => void logout()} title="Sair da conta"><LogOut size={17} /></button>
        </div>
      </header>
      {notice && <div className="global-notice"><span>{notice}</span><button onClick={() => setNotice("")}>Fechar</button></div>}
      {room && socket
        ? <GameTable view={room} socket={socket} currentUser={session.user.id} accessToken={session.accessToken} onNotice={setNotice} onExit={() => setRoom(null)} />
        : <Lobby socket={socket} rooms={rooms} user={session.user} connected={connected} onNotice={setNotice} />}
      <footer className="app-footer"><span>BARALHO · PIF PAF ONLINE</span><span>Jogue com respeito. Boa sorte.</span></footer>
    </div>
  );
}

function AuthScreen({ onSession }: { onSession: (session: Session) => void }) {
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true); setError("");
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    try {
      const response = await fetch(`/api/auth/${register ? "register" : "login"}`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Não foi possível continuar.");
      onSession(result as Session);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Falha de conexão com o servidor."); }
    finally { setBusy(false); }
  };

  return (
    <main className="auth-page">
      <div className="auth-decoration auth-decoration-one" /><div className="auth-decoration auth-decoration-two" />
      <section className="auth-panel">
        <div className="auth-brand"><span className="brand-mark brand-mark-large"><Spade size={24} fill="currentColor" /></span><div><strong>baralho<span className="wordmark-dot">.</span></strong><small>A mesa está aberta</small></div></div>
        <div className="auth-copy"><span className="eyebrow">PIF PAF ONLINE</span><h1>{register ? "Entre para a roda." : "Uma carta muda tudo."}</h1><p>{register ? "Crie sua conta e chame a turma para uma partida." : "Reúna os amigos e veja quem fecha os três jogos primeiro."}</p></div>
        <form className="auth-form" onSubmit={submit}>
          <AnimatePresence initial={false}>
            {register && <motion.label initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>Seu nome<input name="nickname" minLength={2} maxLength={24} placeholder="Como quer aparecer na mesa?" autoComplete="nickname" required /></motion.label>}
          </AnimatePresence>
          <label>E-mail<input name="email" type="email" placeholder="voce@email.com" autoComplete="email" required /></label>
          <label>Senha<input name="password" type="password" minLength={10} maxLength={72} placeholder="Pelo menos 10 caracteres" autoComplete={register ? "new-password" : "current-password"} required /></label>
          {error && <div className="form-error" role="alert">{error}</div>}
          <button className="button button-primary auth-submit" disabled={busy}>{busy ? "Só um instante…" : register ? "Criar conta" : "Entrar na mesa"}<ArrowRight size={17} /></button>
        </form>
        <button className="auth-switch" onClick={() => { setRegister(!register); setError(""); }}>{register ? "Já tem conta? Entrar" : "Primeira vez por aqui? Criar conta"}</button>
        <div className="auth-trust"><ShieldCheck size={15} /><span>Sua mão fica visível só para você.</span></div>
      </section>
      <aside className="auth-side"><div className="side-card card-red">A♥</div><div className="side-card card-black">K♠</div><div className="side-quote"><span>01 / 03</span><p>“Pifou, bateu,<br />levou a rodada.”</p><small>O clássico brasileiro, agora na sua mesa.</small></div></aside>
    </main>
  );
}

function Lobby({ socket, rooms, user, connected, onNotice }: {
  socket: GameSocket | null; rooms: PublicRoom[]; user: Session["user"]; connected: boolean; onNotice: (message: string) => void;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [joinTarget, setJoinTarget] = useState<PublicRoom | null>(null);
  const [filter, setFilter] = useState<"all" | "public" | "private">("public");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const shownRooms = useMemo(() => rooms.filter((room) => {
    const matchesFilter = filter === "all" || (filter === "private" ? room.isPrivate : !room.isPrivate);
    return matchesFilter && room.name.toLowerCase().includes(search.toLowerCase());
  }), [rooms, filter, search]);

  const join = (payload: JoinRoomPayload) => {
    if (!socket) return onNotice("O servidor está reconectando. Tente novamente em instantes.");
    setBusy(true);
    socket.emit("room:join", payload, (result) => {
      setBusy(false);
      if (!result.ok) onNotice(result.error);
      else { setJoinTarget(null); onNotice("Você entrou na sala."); }
    });
  };

  const createRoom = (payload: CreateRoomPayload) => {
    if (!socket) return onNotice("O servidor está reconectando. Tente novamente em instantes.");
    setBusy(true);
    socket.emit("room:create", payload, (result) => {
      setBusy(false);
      if (!result.ok) onNotice(result.error);
      else { setCreateOpen(false); onNotice("Sala criada. Convide a turma!"); }
    });
  };

  return (
    <main className="lobby-page">
      <section className="lobby-hero">
        <div className="hero-copy"><span className="eyebrow"><span className="live-pulse" /> SALÃO DE JOGOS</span><h1>Boa mão,<br /><em>{user.nickname}.</em></h1><p>Escolha uma mesa ou abra a sua. O próximo jogo começa com você.</p></div>
        <div className="hero-illustration" aria-hidden="true"><div className="hero-circle hero-circle-one" /><div className="hero-circle hero-circle-two" /><div className="hero-card hero-card-back">Q<span>♣</span></div><div className="hero-card hero-card-front">A<span>♥</span></div><div className="hero-spark">✦</div></div>
        <div className="hero-bottom"><span><strong>{rooms.length.toString().padStart(2, "0")}</strong> mesas abertas agora</span><span className="hero-divider" /><span>2–8 jogadores por mesa</span><span className="hero-online"><i /> {connected ? "Servidor online" : "Conectando ao servidor"}</span></div>
      </section>

      <section className="lobby-section">
        <div className="section-heading"><div><span className="eyebrow">ENCONTRE UMA MESA</span><h2>Salas disponíveis</h2></div><button className="button button-primary" onClick={() => setCreateOpen(true)}><Plus size={17} /> Criar sala</button></div>
        <div className="lobby-toolbar"><div className="filter-tabs"><button className={filter === "public" ? "active" : ""} onClick={() => setFilter("public")}>Públicas</button><button className={filter === "private" ? "active" : ""} onClick={() => setFilter("private")}>Privadas <LockKeyhole size={13} /></button><button className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>Todas</button></div><label className="searchbox"><span>⌕</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar sala" /></label><button className="icon-button refresh-button" onClick={() => socket?.emit("lobby:watch")} title="Atualizar lista"><RefreshCw size={16} /></button></div>
        {shownRooms.length ? <div className="room-grid">{shownRooms.map((item) => <RoomCard key={item.id} room={item} onJoin={() => item.isPrivate ? setJoinTarget(item) : join({ roomId: item.id })} />)}</div>
          : <div className="empty-rooms"><div className="empty-icon"><Spade size={21} /></div><h3>{rooms.length === 0 ? "A mesa ainda está vazia." : "Nenhuma sala por aqui."}</h3><p>{rooms.length === 0 ? "Crie a primeira sala e convide seus amigos." : "Mude o filtro ou abra uma sala para começar."}</p><button className="button button-outline" onClick={() => setCreateOpen(true)}><Plus size={16} /> Criar uma sala</button></div>}
        <div className="rules-strip"><div className="rules-icon">9<span>♥</span></div><div><strong>Regras do Pif Paf</strong><p>Monte 3 jogos de 3 cartas. Trincas com naipes diferentes ou sequências do mesmo naipe.</p></div><span className="rules-ace">Ás baixo ou alto, sem virar a sequência</span></div>
      </section>

      <AnimatePresence>{createOpen && <RoomModal mode="create" busy={busy} onClose={() => setCreateOpen(false)} onSubmit={(data) => createRoom(data as CreateRoomPayload)} />}{joinTarget && <RoomModal mode="join" room={joinTarget} busy={busy} onClose={() => setJoinTarget(null)} onSubmit={(data) => join(data as JoinRoomPayload)} />}</AnimatePresence>
    </main>
  );
}

function RoomCard({ room, onJoin }: { room: PublicRoom; onJoin: () => void }) {
  return <motion.article className="room-card" layout whileHover={{ y: -3 }}>
    <div className="room-card-top"><span className={`room-type ${room.isPrivate ? "private" : ""}`}>{room.isPrivate ? <><LockKeyhole size={12} /> PRIVADA</> : "PÚBLICA"}</span><span className="room-code">#{room.id}</span></div>
    <h3>{room.name}</h3><div className="room-meta"><span><Users size={14} /> {room.players}/{room.maxPlayers}</span><span>·</span><span>{room.turnSeconds}s por turno</span><span>·</span><span>{room.mode === "single" ? "Partida única" : "Pontos"}</span></div>
    <div className="room-card-bottom"><span className={`seat-dots ${room.players === room.maxPlayers ? "full" : ""}`} aria-label={`${room.players} jogadores`}>{Array.from({ length: Math.min(room.maxPlayers, 8) }).map((_, index) => <i key={index} className={index < room.players ? "filled" : ""} />)}</span><button className="button button-small" disabled={room.players >= room.maxPlayers} onClick={onJoin}>{room.players >= room.maxPlayers ? "Lotada" : "Entrar"}<ArrowRight size={14} /></button></div>
  </motion.article>;
}

function RoomModal({ mode, room, busy, onClose, onSubmit }: {
  mode: "create" | "join"; room?: PublicRoom; busy: boolean; onClose: () => void; onSubmit: (data: CreateRoomPayload | JoinRoomPayload) => void;
}) {
  const [maxPlayers, setMaxPlayers] = useState(4);
  const [deckCount, setDeckCount] = useState(2);
  const [error, setError] = useState("");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setError("");
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    if (mode === "join") { onSubmit({ roomId: room!.id, password: String(values.password ?? "") }); return; }
    onSubmit({
      name: String(values.name), maxPlayers, deckCount,
      turnSeconds: Number(values.turnSeconds) as 15 | 30 | 60,
      mode: String(values.mode) as "single" | "points",
      ...(values.password ? { password: String(values.password) } : {}),
    });
  };

  return <motion.div className="modal-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <motion.section className="modal-card" initial={{ opacity: 0, y: 16, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12 }} role="dialog" aria-modal="true">
      <button className="modal-close" onClick={onClose} aria-label="Fechar">×</button><span className="eyebrow">{mode === "create" ? "NOVA MESA" : "ENTRAR NA MESA"}</span><h2>{mode === "create" ? "Vamos jogar?" : room?.name}</h2><p className="modal-description">{mode === "create" ? "Ajuste a partida e convide quem vai sentar à mesa." : `Sala privada · Código ${room?.id}`}</p>
      <form className="modal-form" onSubmit={submit}>
        {mode === "create" ? <>
          <label>Nome da sala<input name="name" minLength={2} maxLength={32} placeholder="Ex.: Mesa de sábado" required /></label>
          <div className="form-row"><label>Jogadores<select value={maxPlayers} onChange={(event) => { const next = Number(event.target.value); setMaxPlayers(next); setDeckCount(next > 4 ? 3 : 2); }}>{Array.from({ length: 7 }, (_, index) => index + 2).map((count) => <option key={count} value={count}>{count} jogadores</option>)}</select></label><label>Baralhos<select value={deckCount} onChange={(event) => setDeckCount(Number(event.target.value))}>{(maxPlayers <= 4 ? [2] : [3, 4]).map((count) => <option key={count} value={count}>{count} baralhos</option>)}</select></label></div>
          <div className="form-row"><label>Tempo por turno<select name="turnSeconds" defaultValue="30"><option value="15">15 segundos</option><option value="30">30 segundos</option><option value="60">60 segundos</option></select></label><label>Modo<select name="mode" defaultValue="single"><option value="single">Partida única</option><option value="points">Acumular pontos</option></select></label></div>
          <label>Senha <span className="optional-label">opcional</span><input name="password" type="password" maxLength={72} minLength={4} placeholder="Deixe em branco para sala pública" autoComplete="new-password" /></label>
        </> : <label>Senha da sala<input name="password" type="password" autoFocus autoComplete="off" placeholder="Digite a senha" required /></label>}
        {error && <div className="form-error">{error}</div>}
        <button className="button button-primary modal-submit" disabled={busy}>{busy ? "Aguarde…" : mode === "create" ? "Criar sala" : "Entrar na sala"}<ArrowRight size={16} /></button>
      </form>
    </motion.section>
  </motion.div>;
}
