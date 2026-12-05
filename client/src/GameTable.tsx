import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, Clock3, Copy, Crown, Flag, LockKeyhole, MessageCircle, RefreshCw, RotateCcw, Send, ShieldAlert, Spade, Swords } from "lucide-react";
import type { CSSProperties } from "react";
import type { Socket } from "socket.io-client";
import { winningDiscardIds } from "./rules";
import type { Card, ClientToServerEvents, RoomView, ServerToClientEvents } from "./types";

type GameSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export function GameTable({ view, socket, currentUser, accessToken, onNotice, onExit }: {
  view: RoomView; socket: GameSocket; currentUser: string; accessToken: string; onNotice: (message: string) => void; onExit: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [orderedIds, setOrderedIds] = useState<string[]>([]);
  const draggingId = useRef<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [inviteBusy, setInviteBusy] = useState(false);
  const isOwner = view.room.ownerId === currentUser;
  const isMyTurn = view.turnPlayerId === currentUser;
  const hand = useMemo(() => {
    const byId = new Map(view.you.hand.map((card) => [card.id, card]));
    return [...orderedIds.map((id) => byId.get(id)).filter((card): card is Card => Boolean(card)), ...view.you.hand.filter((card) => !orderedIds.includes(card.id))];
  }, [view.you.hand, orderedIds]);
  const winningIds = useMemo(() => winningDiscardIds(view.you.hand), [view.you.hand]);
  const canWin = Boolean(selectedId && winningIds.has(selectedId));
  const timeLeft = view.turnDeadline ? Math.max(0, Math.ceil((view.turnDeadline - now) / 1000)) : null;

  useEffect(() => {
    setOrderedIds((previous) => {
      const ids = new Set(view.you.hand.map((card) => card.id));
      return [...previous.filter((id) => ids.has(id)), ...view.you.hand.filter((card) => !previous.includes(card.id)).map((card) => card.id)];
    });
    if (selectedId && !view.you.hand.some((card) => card.id === selectedId)) setSelectedId(null);
  }, [view.you.hand, selectedId]);

  useEffect(() => {
    if (!view.turnDeadline) return;
    const interval = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(interval);
  }, [view.turnDeadline]);

  const startGame = () => socket.emit("game:start", (result) => { if (!result.ok) onNotice(result.error); });
  const resetGame = () => {
    if (!window.confirm("Resetar a mesa? A rodada e a pontuação serão apagadas para todos os jogadores.")) return;
    socket.emit("game:reset", (result) => { if (!result.ok) onNotice(result.error); else onNotice("Mesa resetada. O host já pode iniciar uma nova partida."); });
  };
  const draw = (from: "stock" | "discard") => socket.emit("game:draw", { from }, (result) => { if (!result.ok) onNotice(result.error); });
  const discard = (declareWin: boolean) => {
    if (!selectedId) return;
    socket.emit("game:discard", { cardId: selectedId, ...(declareWin ? { declareWin: true } : {}) }, (result) => {
      if (!result.ok) onNotice(result.error); else setSelectedId(null);
    });
  };
  const leave = () => {
    const event = view.room.status === "playing" ? "game:forfeit" : "room:leave";
    if (event === "game:forfeit") socket.emit("game:forfeit", (result) => { if (!result.ok) onNotice(result.error); else { onExit(); onNotice("Você saiu da partida."); } });
    else socket.emit("room:leave", (result) => { if (!result.ok) onNotice(result.error); else { onExit(); onNotice("Você saiu da sala."); } });
  };
  const shareInvite = async () => {
    setInviteBusy(true);
    try {
      const response = await fetch(`/api/rooms/${view.room.id}/invite`, { method: "POST", headers: { Authorization: `Bearer ${accessToken}` } });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Convite indisponível.");
      const url = new URL(window.location.href);
      url.search = new URLSearchParams({ room: view.room.id, invite: body.inviteToken }).toString();
      await navigator.clipboard.writeText(url.toString());
      onNotice("Link de convite copiado. Ele expira em 10 minutos.");
    } catch (error) { onNotice(error instanceof Error ? error.message : "Não foi possível criar o convite."); }
    finally { setInviteBusy(false); }
  };

  const winner = view.players.find((player) => player.id === view.winnerId);
  const orderedPlayers = view.players;
  return <main className="game-page">
    <div className="game-heading">
      <div className="game-heading-left"><button className="back-button" onClick={leave} title={view.room.status === "playing" ? "Desistir e sair" : "Sair da sala"}><ArrowLeft size={17} /></button><div><div className="game-title-row"><h1>{view.room.name}</h1>{view.room.isPrivate && <span className="private-chip"><LockKeyhole size={12} /> Privada</span>}</div><div className="game-subtitle"><span>#{view.room.id}</span><i />{view.room.maxPlayers} lugares<i />{view.room.deckCount} baralhos<i />{view.room.mode === "single" ? "Partida única" : `Pontos · rodada ${view.roundNumber || 1}`}</div></div></div>
      <div className="game-heading-actions">{view.room.status === "waiting" && isOwner && <button className="button button-outline button-share" onClick={() => void shareInvite()} disabled={inviteBusy}><Copy size={15} />{inviteBusy ? "Gerando…" : "Copiar convite"}</button>}{isOwner && view.room.status !== "waiting" && <button className="button button-reset" onClick={resetGame} title="Apaga a rodada e zera a pontuação de todos"><RotateCcw size={14} />Resetar mesa</button>}<button className="button button-danger-ghost" onClick={leave}><Flag size={15} />{view.room.status === "playing" ? "Desistir" : "Sair"}</button></div>
    </div>

    <div className="game-layout">
      <section className="table-column">
        <div className={`table-arena ${view.room.status === "waiting" ? "is-waiting" : ""}`}>
          <div className="table-ornament table-ornament-left">✦</div><div className="table-ornament table-ornament-right">✦</div>
          <div className="felt-table"><div className="felt-inner" />
            {orderedPlayers.map((player, index) => <PlayerSeat key={player.id} player={player} index={index} players={orderedPlayers} currentUser={currentUser} now={now} />)}
            <div className="table-center">
              {view.room.status === "waiting" ? <WaitingCenter view={view} isOwner={isOwner} onStart={startGame} onInvite={() => void shareInvite()} /> : view.room.status === "finished" ? <div className="result-center"><span className="result-crown"><Crown size={21} /></span><strong>{winner ? `${winner.name} venceu!` : "Rodada encerrada"}</strong><span>{winner ? "Parabéns pela batida." : "A rodada terminou sem vencedor."}</span>{view.room.mode === "points" && isOwner && view.players.length >= 2 && <button className="button button-primary next-round-button" onClick={startGame}>Próxima rodada <ArrowLeft size={14} className="next-round-arrow" /></button>}</div> : <>
                <div className={`turn-pill ${isMyTurn ? "your-turn" : ""}`}><i />{isMyTurn ? "Sua vez" : `Vez de ${orderedPlayers.find((player) => player.id === view.turnPlayerId)?.name ?? "…"}`}</div>
                <div className="piles-row">
                  <button className={`deck-pile ${isMyTurn && view.phase === "draw" && view.stockCount ? "pile-ready" : ""}`} onClick={() => draw("stock")} disabled={!isMyTurn || view.phase !== "draw" || !view.stockCount} title="Comprar do monte"><span className="deck-back"><i>♠</i></span><span className="deck-count">{view.stockCount}</span></button>
                  <div className="pile-separator"><Swords size={14} /></div>
                  <button className={`discard-pile ${isMyTurn && view.phase === "draw" && view.topDiscard ? "pile-ready" : ""}`} onClick={() => draw("discard")} disabled={!isMyTurn || view.phase !== "draw" || !view.topDiscard} title="Pegar do descarte">{view.topDiscard ? <CardImage card={view.topDiscard} className="pile-card" /> : <span className="empty-discard">—</span>}<small>Descarte <b>{view.discardCount}</b></small></button>
                </div>
                <div className="pile-caption">{view.phase === "draw" ? (isMyTurn ? "Escolha de onde comprar" : "Aguardando compra") : (isMyTurn ? "Agora descarte uma carta" : "Aguardando descarte")}</div>
                {timeLeft !== null && <div className={`turn-clock ${timeLeft <= 5 ? "urgent" : ""}`}><Clock3 size={13} />{timeLeft}s</div>}
              </>}
            </div>
          </div>
        </div>

        <section className={`hand-panel ${view.room.status === "waiting" ? "hand-hidden" : ""} ${view.room.status === "finished" && view.winningMelds.length ? "winning-hand-panel" : ""}`}>
          <div className="hand-heading"><div><span className="eyebrow">{view.room.status === "finished" && view.winningMelds.length ? "JOGOS DA BATIDA" : "SUA MÃO"}</span><span className="hand-count">{view.room.status === "finished" && view.winningMelds.length ? "3 jogos · 9 cartas" : `${view.you.hand.length} cartas`}</span>{view.pifado && <span className="pifado-chip">PIFADO · POR UMA</span>}</div>{view.room.status === "playing" && isMyTurn && view.phase === "discard" && <span className="hand-tip">Selecione uma carta para descartar <ArrowDown size={13} /></span>}</div>
          {view.room.status === "playing" ? <div className="hand-cards" onDragOver={(event) => event.preventDefault()}>{hand.map((card, index) => <button key={card.id} className={`hand-card ${selectedId === card.id ? "selected" : ""} ${card.id === view.lockedCardId ? "locked-card" : ""} ${winningIds.has(card.id) ? "winning-option" : ""}`} style={{ "--card-index": index, zIndex: selectedId === card.id ? 30 : index + 1 } as CSSProperties} draggable onDragStart={(event) => { draggingId.current = card.id; event.dataTransfer.setData("text/card-id", card.id); }} onDragEnd={() => { draggingId.current = null; }} onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
            event.preventDefault(); event.stopPropagation();
            const dragged = draggingId.current;
            if (!dragged || dragged === card.id) return;
            setOrderedIds((ids) => { const copy = [...ids]; const from = copy.indexOf(dragged); const to = copy.indexOf(card.id); if (from < 0 || to < 0) return copy; copy.splice(from, 1); copy.splice(to, 0, dragged); return copy; });
          }} onClick={() => {
            if (!isMyTurn || view.phase !== "discard") return;
            if (card.id === view.lockedCardId) return onNotice("Essa carta não pode ser devolvida à lixeira nesta jogada.");
            setSelectedId(selectedId === card.id ? null : card.id);
          }} aria-label={`${card.rank} de ${card.suit}${card.id === view.lockedCardId ? ", não pode descartar agora" : ""}`}><CardImage card={card} className="hand-card-image" />{card.id === view.lockedCardId && <span className="locked-badge"><LockKeyhole size={11} /></span>}</button>)}</div> : view.room.status === "finished" && view.winningMelds.length > 0 ? <div className="winning-melds">{view.winningMelds.map((meld, index) => <div className="winning-meld" key={`${meld[0]?.id ?? "meld"}-${index}`}><span className="winning-meld-label">JOGO {index + 1}</span><div>{meld.map((card) => <CardImage key={card.id} card={card} className="winning-card" />)}</div></div>)}</div> : <div className="waiting-hand"><span>{view.room.status === "finished" ? "A rodada terminou sem uma batida." : "As cartas serão distribuídas quando a partida começar."}</span></div>}
          {view.room.status === "playing" && isMyTurn && view.phase === "discard" && <div className="hand-actions"><button className="button button-outline" disabled={!selectedId} onClick={() => discard(false)}>Descartar</button>{canWin && <button className="button button-primary win-button" onClick={() => discard(true)}><Crown size={15} /> Bater e vencer</button>}</div>}
          {view.room.status === "finished" && <div className="finished-note"><Crown size={15} /> {winner?.id === currentUser ? "Você bateu!" : winner ? `${winner.name} bateu nesta rodada.` : "Fim da rodada."}</div>}
        </section>
        {view.room.status === "finished" && view.room.mode === "points" && <div className="score-strip"><div className="score-title">PONTOS ACUMULADOS · RODADA {view.roundNumber}</div>{view.players.map((player) => <div key={player.id} className={`score-item ${player.id === view.winnerId ? "score-winner" : ""}`}><span>{player.name}{player.id === currentUser ? " (você)" : ""}</span><strong>{player.score}</strong></div>)}</div>}
      </section>

      <ChatPanel view={view} socket={socket} />
    </div>
  </main>;
}

function WaitingCenter({ view, isOwner, onStart, onInvite }: { view: RoomView; isOwner: boolean; onStart: () => void; onInvite: () => void }) {
  return <div className="waiting-center"><div className="waiting-emblem"><Spade size={23} fill="currentColor" /></div><span className="eyebrow">MESA ABERTA</span><strong>{view.players.length} de {view.room.maxPlayers} jogadores</strong><p>{view.players.length < 2 ? "Esperando pelo menos mais uma pessoa…" : "Tudo pronto para começar."}</p>{isOwner && <button className="button button-primary start-button" disabled={view.players.length < 2} onClick={onStart}><Swords size={15} /> Começar partida</button>}{view.room.isPrivate && isOwner && <button className="text-button" onClick={onInvite}><Copy size={13} /> Copiar link de convite</button>}</div>;
}

function PlayerSeat({ player, index, players, currentUser, now }: {
  player: RoomView["players"][number]; index: number; players: RoomView["players"]; currentUser: string; now: number;
}) {
  const selfIndex = players.findIndex((candidate) => candidate.id === currentUser);
  const relativeIndex = (index - selfIndex + players.length) % players.length;
  const angle = Math.PI / 2 + (2 * Math.PI * relativeIndex) / Math.max(players.length, 1);
  const x = 50 + Math.cos(angle) * (players.length <= 2 ? 0 : 40);
  const y = 50 + Math.sin(angle) * 38;
  const remaining = player.disconnectedUntil ? Math.max(0, Math.ceil((player.disconnectedUntil - now) / 1000)) : null;
  return <div className={`player-seat ${player.isSelf ? "seat-self" : ""} ${!player.connected ? "seat-disconnected" : ""}`} style={{ left: `${x}%`, top: `${y}%` }}>
    <span className="seat-avatar-wrap"><span className={`avatar ${player.isSelf ? "avatar-self" : ""}`}>{player.name.slice(0, 1).toUpperCase()}</span>{player.id === players[0]?.id && <i className="dealer-mark">D</i>}{player.id === players.find((item) => item.id === currentUser)?.id && <i className="seat-online-dot" />}</span>
    <span className="seat-name">{player.isSelf ? "Você" : player.name}</span><span className="seat-info">{player.handCount} cartas{player.score ? ` · ${player.score} pts` : ""}</span>{remaining !== null && <span className="reconnect-tag"><RefreshCw size={10} /> {remaining}s</span>}
  </div>;
}

function CardImage({ card, className }: { card: Card; className: string }) {
  const src = `/cards/${card.rank}_${card.suit}.png`;
  return <img className={className} src={src} alt={`${card.rank} de ${card.suit}`} draggable={false} />;
}

function ChatPanel({ view, socket }: { view: RoomView; socket: GameSocket }) {
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [mutedUsers, setMutedUsers] = useState<Set<string>>(() => new Set<string>());
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; }, [view.chat.length]);
  const visibleMessages = view.chat.filter((item) => !mutedUsers.has(item.userId));
  const mutedPlayers = [...mutedUsers].map((id) => ({ id, name: view.chat.find((item) => item.userId === id)?.nickname ?? "jogador" }));
  const send = (text = message) => {
    if (!text.trim()) return;
    socket.emit("chat:send", { text }, (result) => { if (!result.ok) setError(result.error); else setError(""); });
    setMessage("");
  };
  return <aside className="chat-panel">
    <div className="chat-heading"><div><MessageCircle size={17} /><strong>Conversa da mesa</strong></div><span>{view.chat.length}/50</span></div>
    <div className="chat-messages" ref={scrollRef}>{visibleMessages.length === 0 ? <div className="chat-empty"><span className="chat-empty-mark">✦</span><strong>{view.chat.length ? "Mensagens filtradas." : "O silêncio antes da primeira carta."}</strong><p>{view.chat.length ? "Você pode reativar alguém nas mensagens da mesa." : "As mensagens aparecem só para quem está nesta sala."}</p></div> : visibleMessages.map((item) => <div className="chat-message" key={item.id}><div className="chat-avatar avatar">{item.nickname.slice(0, 1).toUpperCase()}</div><div className="chat-message-body"><div><strong>{item.nickname}</strong><time>{new Date(item.sentAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</time></div><p>{item.text}</p>{item.userId !== view.you.id && <button className="chat-mute" onClick={() => setMutedUsers((previous) => { const next = new Set(previous); if (next.has(item.userId)) next.delete(item.userId); else next.add(item.userId); return next; })}>{mutedUsers.has(item.userId) ? "Desmutar jogador" : "Mutar jogador"}</button>}</div></div>)}</div>
    {mutedPlayers.length > 0 && <div className="muted-list"><span>Mutados</span>{mutedPlayers.map((player) => <button key={player.id} onClick={() => setMutedUsers((previous) => { const next = new Set(previous); next.delete(player.id); return next; })}>{player.name} <span>×</span></button>)}</div>}
    <div className="quick-replies"><span>RÁPIDAS</span>{["Boa jogada!", "Pifado!", "Rápido!"].map((text) => <button key={text} onClick={() => send(text)} disabled={view.room.status === "finished"}>{text}</button>)}</div>
    <form className="chat-input" onSubmit={(event) => { event.preventDefault(); send(); }}><input value={message} onChange={(event) => { setMessage(event.target.value); setError(""); }} maxLength={300} placeholder={view.room.status === "finished" ? "Partida encerrada" : "Escreva uma mensagem…"} disabled={view.room.status === "finished"} /><button type="submit" disabled={!message.trim() || view.room.status === "finished"} aria-label="Enviar mensagem"><Send size={15} /></button></form>
    {error && <div className="chat-error"><ShieldAlert size={13} /> {error}</div>}
    <div className="chat-footnote"><span className="seat-online-dot" /> Somente jogadores da sala podem ler</div>
  </aside>;
}
