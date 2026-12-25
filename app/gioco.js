/* Che anno era? — gioco musicale multiplayer.
 * Il telefono che crea la stanza ("host") tiene lo stato della partita e fa suonare la musica.
 * Gli altri telefoni si collegano direttamente all'host con PeerJS (WebRTC): nessun server da pagare. */
(() => {
  'use strict';

  const PREFISSO = 'cheannoera-v1-';
  const SFIDA_MS = 15000;
  const GETTONI_INIZIALI = 2;
  const MAX_GETTONI = 5;
  const PARTENZA_SEC = 30; // la canzone parte dal secondo 30, dopo l'intro
  const PEER_OPTS = { debug: 1 };
  const C = window.CANZONI;

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const casuale = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  // L'identità del giocatore resta nella scheda del browser, così se ricarica la pagina rientra al suo posto.
  let mioPid = sessionStorage.getItem('cae-pid') || casuale();
  sessionStorage.setItem('cae-pid', mioPid);

  let ruolo = null;   // 'host' | 'ospite'
  let codice = null;
  let peer = null;
  let V = null;       // vista della partita mostrata a schermo
  let selSlot = null; // punto della linea del tempo scelto ma non ancora confermato
  let chiaveFase = '';
  let obiettivoScelto = 10;
  const aperti = new Set(); // giocatori aperti nel riquadro "Tavolo"

  /* ---------------- Interfaccia comune ---------------- */

  function toast(testo, ms = 2800) {
    const t = $('#toast');
    t.textContent = testo;
    t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { t.hidden = true; }, ms);
  }

  function statoRete(testo, ok) {
    const r = $('#rete');
    r.hidden = false;
    r.textContent = testo;
    r.className = 'rete ' + (ok ? 'ok' : 'ko');
  }

  function fai(d) {
    if (ruolo === 'host') azione(mioPid, d);
    else invia(d);
  }

  function nomeInserito() {
    const n = $('#nome').value.trim().slice(0, 16);
    if (!n) { toast('Scrivi prima il tuo nome'); $('#nome').focus(); return null; }
    localStorage.setItem('cae-nome', n);
    return n;
  }

  function apriGioco() {
    $('#home').hidden = true;
    $('#gioco').hidden = false;
    history.replaceState(null, '', location.pathname + '?stanza=' + codice);
  }

  /* ---------------- HOST: stato e regole ---------------- */

  let S = null;            // stato completo (solo sull'host)
  const conns = new Map(); // peerId -> { conn, pid }
  let timerSfida = null;

  function mescola(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  const trova = (pid) => S.giocatori.find((g) => g.pid === pid);
  const attivo = () => S.giocatori[S.turno];
  const annoDi = (i) => C[i].anno;

  function nomeUnico(nome) {
    let n = nome, k = 2;
    while (S.giocatori.some((g) => g.nome.toLowerCase() === n.toLowerCase())) n = `${nome} ${k++}`;
    return n;
  }

  function nuovoStato(nome) {
    return {
      hostPid: mioPid, fase: 'lobby', obiettivo: 10, turno: 0,
      giocatori: [{ pid: mioPid, nome, carte: [], gettoni: GETTONI_INIZIALI, online: true }],
      mazzo: [], carta: null, contatore: 0,
      posizione: null, sfide: [], passati: [], sfidaFine: 0, esito: null, bonus: [],
    };
  }

  function slotCorretto(carte, slot, anno) {
    const prima = slot > 0 ? annoDi(carte[slot - 1]) : -Infinity;
    const dopo = slot < carte.length ? annoDi(carte[slot]) : Infinity;
    return prima <= anno && anno <= dopo;
  }
  const slotValido = (slot, g) => Number.isInteger(slot) && slot >= 0 && slot <= g.carte.length;

  function inserisciOrdinato(g, i) {
    let k = 0;
    while (k < g.carte.length && annoDi(g.carte[k]) <= annoDi(i)) k++;
    g.carte.splice(k, 0, i);
  }

  // Con Spotify si usano solo le canzoni di cui conosciamo già il codice Spotify:
  // così il gioco non deve cercarle (la ricerca di Spotify ha un limite di richieste).
  function indiciGiocabili() {
    const tutte = C.map((_, i) => i);
    return musica === 'spotify' ? tutte.filter((i) => C[i].sp) : tutte;
  }

  function pesca() {
    if (!S.mazzo.length) {
      const usate = new Set(S.giocatori.flatMap((g) => g.carte));
      S.mazzo = mescola(indiciGiocabili().filter((i) => !usate.has(i)));
    }
    return S.mazzo.pop();
  }

  function nuovaCarta() {
    S.carta = pesca();
    S.contatore++;
    Object.assign(S, { fase: 'ascolto', posizione: null, sfide: [], passati: [], esito: null, bonus: [] });
  }

  function avvia() {
    S.mazzo = mescola(indiciGiocabili());
    S.giocatori.forEach((g) => { g.carte = [S.mazzo.pop()]; g.gettoni = GETTONI_INIZIALI; });
    S.turno = Math.floor(Math.random() * S.giocatori.length);
    S.vincitori = null;
    nuovaCarta();
    mantieniSchermoAcceso();
  }

  function rivela() {
    clearInterval(timerSfida);
    const a = attivo();
    const anno = annoDi(S.carta);
    const ok = slotCorretto(a.carte, S.posizione, anno);
    let vincitore = null;
    if (ok) {
      a.carte.splice(S.posizione, 0, S.carta);
      vincitore = a.pid;
    } else {
      const s = S.sfide.find((x) => slotCorretto(a.carte, x.slot, anno));
      if (s) { inserisciOrdinato(trova(s.pid), S.carta); vincitore = s.pid; }
    }
    S.esito = { ok, vincitore };
    S.fase = 'rivelazione';
  }

  function avviaTimerSfida() {
    S.sfidaFine = Date.now() + SFIDA_MS;
    clearInterval(timerSfida);
    timerSfida = setInterval(() => {
      if (S.fase !== 'sfida') return clearInterval(timerSfida);
      if (Date.now() >= S.sfidaFine) rivela();
      aggiorna();
    }, 1000);
  }

  function controllaFineSfida() {
    const a = attivo();
    const finito = S.giocatori.every((g) => g === a || S.passati.includes(g.pid) ||
      S.sfide.some((s) => s.pid === g.pid) || g.gettoni < 1);
    if (finito) rivela();
  }

  function prossimoTurno() {
    const arrivati = S.giocatori.filter((g) => g.carte.length >= S.obiettivo);
    if (arrivati.length) {
      const max = Math.max(...arrivati.map((g) => g.carte.length));
      S.vincitori = arrivati.filter((g) => g.carte.length === max).map((g) => g.pid);
      S.fase = 'fine';
      return;
    }
    S.turno = (S.turno + 1) % S.giocatori.length;
    nuovaCarta();
  }

  function rimuovi(pid) {
    const idx = S.giocatori.findIndex((g) => g.pid === pid);
    if (idx < 0 || pid === S.hostPid) return;
    const eraAttivo = idx === S.turno;
    S.giocatori.splice(idx, 1);
    if (idx < S.turno) S.turno--;
    if (S.turno >= S.giocatori.length) S.turno = 0;
    if (eraAttivo && ['ascolto', 'sfida'].includes(S.fase)) { clearInterval(timerSfida); nuovaCarta(); }
    else if (S.fase === 'sfida') controllaFineSfida();
  }

  function azione(pid, d) {
    const g = trova(pid);
    if (!g) return;
    const a = S.fase === 'lobby' ? null : attivo();
    const host = pid === S.hostPid;
    switch (d.tipo) {
      case 'inizia':
        if (!host || S.fase !== 'lobby' || S.giocatori.length < 2) return;
        S.obiettivo = [5, 8, 10, 12].includes(d.obiettivo) ? d.obiettivo : 10;
        avvia();
        break;
      case 'conferma':
        if (S.fase !== 'ascolto' || g !== a || !slotValido(d.slot, a)) return;
        S.posizione = d.slot;
        if (S.giocatori.some((x) => x !== a && x.gettoni > 0)) {
          S.fase = 'sfida';
          avviaTimerSfida();
        } else rivela();
        break;
      case 'salta':
        if (S.fase !== 'ascolto' || g !== a || g.gettoni < 1) return;
        g.gettoni--;
        nuovaCarta();
        avvisaTutti(`${g.nome} ha saltato la canzone`);
        break;
      case 'sfida':
        if (S.fase !== 'sfida' || g === a || g.gettoni < 1) return;
        if (S.sfide.some((s) => s.pid === pid) || S.passati.includes(pid)) return;
        if (!slotValido(d.slot, a) || d.slot === S.posizione || S.sfide.some((s) => s.slot === d.slot)) return;
        g.gettoni--;
        S.sfide.push({ pid, slot: d.slot });
        controllaFineSfida();
        break;
      case 'passa':
        if (S.fase !== 'sfida' || g === a) return;
        if (!S.passati.includes(pid)) S.passati.push(pid);
        controllaFineSfida();
        break;
      case 'bonus': { // chiunque può segnare chi ha indovinato titolo e artista (un tocco dà, un altro toglie)
        const t = trova(d.pid);
        if (S.fase !== 'rivelazione' || !t) return;
        S.bonus = S.bonus || [];
        if (S.bonus.includes(t.pid)) { S.bonus = S.bonus.filter((x) => x !== t.pid); t.gettoni = Math.max(0, t.gettoni - 1); }
        else if (t.gettoni < MAX_GETTONI) { S.bonus.push(t.pid); t.gettoni++; }
        break;
      }
      case 'prossimo':
        if (S.fase !== 'rivelazione' || (g !== a && !host)) return;
        prossimoTurno();
        break;
      case 'nuova':
        if (!host || S.fase !== 'fine') return;
        S.fase = 'lobby';
        S.giocatori.forEach((x) => { x.carte = []; });
        break;
      case 'rimuovi':
        if (!host) return;
        rimuovi(d.pid);
        break;
      default:
        return;
    }
    aggiorna();
  }

  function vista() {
    const scoperta = S.fase === 'rivelazione' || S.fase === 'fine';
    const carta = (i) => ({ a: C[i].artista, t: C[i].titolo, y: C[i].anno });
    return {
      codice, fase: S.fase, turno: S.turno, obiettivo: S.obiettivo, contatore: S.contatore,
      hostPid: S.hostPid,
      giocatori: S.giocatori.map((g) => ({ pid: g.pid, nome: g.nome, gettoni: g.gettoni, online: g.online, carte: g.carte.map(carta) })),
      posizione: S.posizione, sfide: S.sfide, passati: S.passati,
      restante: S.fase === 'sfida' ? Math.max(0, Math.ceil((S.sfidaFine - Date.now()) / 1000)) : 0,
      esito: S.esito, bonus: S.bonus || [], vincitori: S.vincitori || null,
      carta: scoperta && S.carta != null ? carta(S.carta) : null,
    };
  }

  function aggiorna() {
    localStorage.setItem('cae-host', JSON.stringify({ codice, S, ts: Date.now() }));
    const v = vista();
    for (const { conn } of conns.values()) if (conn.open) conn.send({ tipo: 'stato', stato: v });
    V = v;
    musicaSegui();
    render();
  }

  function avvisaTutti(testo) {
    for (const { conn } of conns.values()) if (conn.open) conn.send({ tipo: 'avviso', testo });
    toast(testo);
  }

  function creaStanza(nome, salvato) {
    ruolo = 'host';
    if (salvato) {
      codice = salvato.codice;
      S = salvato.S;
      mioPid = S.hostPid;
      sessionStorage.setItem('cae-pid', mioPid);
      S.giocatori.forEach((g) => { g.online = g.pid === mioPid; });
    } else {
      codice = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join('');
      S = nuovoStato(nome);
    }
    apriGioco();
    $('#musica').hidden = false;
    musica = fonte;
    if (musica === 'spotify') { $('#musica').classList.add('sp'); $('#musica-stato').textContent = 'Spotify'; }
    else caricaYouTube();
    apriPeerHost(salvato ? 0 : -1);
    if (S.fase === 'sfida') avviaTimerSfida();
    aggiorna();
  }

  function apriPeerHost(tentativo) {
    statoRete('Apro la stanza…');
    peer = new Peer(PREFISSO + codice, PEER_OPTS);
    peer.on('open', () => statoRete('Stanza aperta', true));
    peer.on('connection', (c) => {
      c.on('data', (d) => ricevutoDaOspite(d, c));
      c.on('close', () => {
        const info = conns.get(c.peer);
        conns.delete(c.peer);
        if (!info) return;
        const g = trova(info.pid);
        if (g && ![...conns.values()].some((x) => x.pid === info.pid)) { g.online = false; aggiorna(); }
      });
    });
    peer.on('disconnected', () => {
      statoRete('Riconnessione…');
      setTimeout(() => { if (!peer.destroyed) peer.reconnect(); }, 2000);
    });
    peer.on('error', (e) => {
      if (e.type === 'unavailable-id') {
        peer.destroy();
        if (tentativo < 0) { // stanza nuova: il codice è già usato da qualcun altro, ne scelgo un altro
          codice = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join('');
          apriGioco(); aggiorna(); apriPeerHost(-1);
        } else if (tentativo < 15) { // stanza ripresa: il server deve ancora liberare il vecchio codice
          statoRete('Riapro la stanza…');
          setTimeout(() => apriPeerHost(tentativo + 1), 3000);
        } else statoRete('Codice occupato: crea una nuova stanza');
      } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type)) {
        statoRete('Connessione assente');
      }
    });
  }

  function ricevutoDaOspite(d, c) {
    if (!d || typeof d !== 'object') return;
    if (d.tipo === 'entra') {
      const pid = String(d.pid || '').slice(0, 40);
      if (!pid) return;
      let g = trova(pid);
      if (!g) {
        if (S.fase !== 'lobby') { c.send({ tipo: 'rifiuto', testo: 'La partita è già iniziata. Aspetta la prossima!' }); return; }
        if (S.giocatori.length >= 8) { c.send({ tipo: 'rifiuto', testo: 'La stanza è piena (massimo 8).' }); return; }
        g = { pid, nome: nomeUnico(String(d.nome || 'Ospite').trim().slice(0, 16) || 'Ospite'), carte: [], gettoni: GETTONI_INIZIALI, online: true };
        S.giocatori.push(g);
      }
      g.online = true;
      conns.set(c.peer, { conn: c, pid });
      aggiorna();
      return;
    }
    const info = conns.get(c.peer);
    if (info) azione(info.pid, d);
  }

  /* ---------------- HOST: musica da YouTube ---------------- */

  let yt = null, ytPronto = false, cartaCaricata = null, inPlay = false;

  function caricaYouTube() {
    window.onYouTubeIframeAPIReady = () => {
      yt = new YT.Player('yt', {
        width: 200, height: 200,
        playerVars: { controls: 0, disablekb: 1, fs: 0, rel: 0, playsinline: 1, iv_load_policy: 3, modestbranding: 1 },
        events: {
          onReady: () => { ytPronto = true; musicaSegui(); },
          onStateChange: (e) => {
            inPlay = e.data === YT.PlayerState.PLAYING;
            $('#disco').classList.toggle('gira', inPlay);
            $('#musica-stato').textContent = inPlay ? 'In riproduzione' : e.data === YT.PlayerState.BUFFERING ? 'Carico…'
              : e.data === YT.PlayerState.CUED ? 'Nuova canzone: premi Suona' : 'In pausa';
          },
          onError: () => {
            if (S && S.fase === 'ascolto') {
              avvisaTutti('Video non disponibile: pesco un’altra canzone');
              nuovaCarta();
              aggiorna();
            }
          },
        },
      });
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(s);
  }

  function musicaSegui() {
    if (musica === 'spotify') return spSegui();
    if (!ytPronto || !S) return;
    if (S.fase === 'lobby' || S.fase === 'fine') {
      if (cartaCaricata != null) { yt.stopVideo(); cartaCaricata = null; }
      return;
    }
    if (S.carta !== cartaCaricata) {
      cartaCaricata = S.carta;
      yt.cueVideoById({ videoId: C[S.carta].yt, startSeconds: PARTENZA_SEC });
      $('#musica-stato').textContent = 'Nuova canzone: premi Suona';
    }
  }

  /* ---------------- HOST: musica da Spotify (serve Premium) ---------------- */
  // Il sito comanda l'app Spotify (sul telefono o su una cassa Spotify Connect) tramite le API di Spotify.

  const SP_REDIRECT = location.origin + location.pathname;
  const SP_TOKEN_URL = 'https://accounts.spotify.com/api/token';
  let fonte = localStorage.getItem('cae-fonte') === 'spotify' ? 'spotify' : 'youtube'; // scelta sulla pagina iniziale
  let musica = null; // fonte usata nella partita in corso
  const spUri = new Map(); // canzone -> brano Spotify trovato (o null)

  const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const spCollegato = () => !!localStorage.getItem('cae-sp-token');

  async function spCollega() {
    const id = ($('#sp-client').value.trim() || localStorage.getItem('cae-sp-client') || '');
    if (!/^[0-9a-f]{32}$/i.test(id)) { $('#sp-config').open = true; toast('Incolla il Client ID della tua app Spotify (32 caratteri)'); return; }
    if (!window.crypto || !crypto.subtle) { toast('Spotify funziona solo dal sito online (https)'); return; }
    localStorage.setItem('cae-sp-client', id);
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    localStorage.setItem('cae-sp-verifier', verifier);
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
      client_id: id, response_type: 'code', redirect_uri: SP_REDIRECT, code_challenge_method: 'S256',
      code_challenge: challenge, scope: 'user-modify-playback-state user-read-playback-state',
    });
  }

  async function spSalvaToken(r) {
    const j = await r.json();
    if (!r.ok) throw new Error(j.error_description || j.error || r.status);
    const vecchio = JSON.parse(localStorage.getItem('cae-sp-token') || '{}');
    localStorage.setItem('cae-sp-token', JSON.stringify({ access: j.access_token, refresh: j.refresh_token || vecchio.refresh, exp: Date.now() + j.expires_in * 1000 }));
  }

  // Ritorno dalla pagina di accesso di Spotify (?code=...)
  async function spRitorno() {
    const q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return;
    history.replaceState(null, '', location.pathname);
    if (q.has('error')) { toast('Collegamento a Spotify annullato'); return; }
    try {
      await spSalvaToken(await fetch(SP_TOKEN_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: localStorage.getItem('cae-sp-client'), grant_type: 'authorization_code', code: q.get('code'), redirect_uri: SP_REDIRECT, code_verifier: localStorage.getItem('cae-sp-verifier') }),
      }));
      fonte = 'spotify';
      localStorage.setItem('cae-fonte', fonte);
      toast('Spotify collegato ✓');
    } catch (e) { toast('Errore Spotify: ' + e.message, 7000); }
  }

  async function spToken() {
    const t = JSON.parse(localStorage.getItem('cae-sp-token') || 'null');
    if (!t) return null;
    if (Date.now() < t.exp - 60000) return t.access;
    try {
      await spSalvaToken(await fetch(SP_TOKEN_URL, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: localStorage.getItem('cae-sp-client') }),
      }));
      return JSON.parse(localStorage.getItem('cae-sp-token')).access;
    } catch (e) { localStorage.removeItem('cae-sp-token'); return null; }
  }

  let spPausaFino = Number(localStorage.getItem('cae-sp-pausa')) || 0; // Spotify ha chiesto di aspettare fino a questo momento

  function spAttesaTesto() {
    const min = Math.ceil((spPausaFino - Date.now()) / 60000);
    return min <= 1 ? 'meno di un minuto' : min < 120 ? `${min} minuti` : `circa ${Math.round(min / 60)} ore`;
  }

  async function sp(metodo, percorso, corpo) {
    if (Date.now() < spPausaFino) {
      toast(`Spotify ha chiesto di aspettare ancora ${spAttesaTesto()} prima di nuove richieste. Nel frattempo puoi giocare con YouTube.`, 9000);
      return { status: 429, ok: false, attesa: true };
    }
    const tok = await spToken();
    if (!tok) { toast('Spotify non è più collegato: ricollegalo dalla pagina iniziale', 7000); return { status: 401, ok: false }; }
    try {
      const r = await fetch('https://api.spotify.com/v1' + percorso, {
        method: metodo,
        headers: Object.assign({ Authorization: 'Bearer ' + tok }, corpo ? { 'Content-Type': 'application/json' } : {}),
        body: corpo ? JSON.stringify(corpo) : undefined,
      });
      if (r.status === 429) {
        const sec = Number(r.headers.get('Retry-After')) || 60;
        spPausaFino = Date.now() + sec * 1000;
        localStorage.setItem('cae-sp-pausa', String(spPausaFino));
        let motivo = '';
        try { motivo = ((await r.json()).error || {}).reason || ''; } catch (e) { /* nessun dettaglio */ }
        toast(motivo === 'QUOTA_EXCEEDED'
          ? `Hai finito le richieste a Spotify disponibili per ora. Riprova tra ${spAttesaTesto()}; intanto puoi giocare con YouTube.`
          : `Troppe richieste a Spotify: riprova tra ${spAttesaTesto()}. Intanto puoi giocare con YouTube.`, 10000);
        return { status: 429, ok: false, attesa: true };
      }
      return r;
    } catch (e) { return { status: 0, ok: false }; }
  }

  async function spCerca(i) {
    if (C[i].sp) return 'spotify:track:' + C[i].sp;
    if (spUri.has(i)) return spUri.get(i);
    const c = C[i];
    // "Elton John (Il re leone)" -> "Elton John"; "Brad Kane & Lea Salonga" -> "Brad Kane"
    const artista = c.artista.replace(/\([^)]*\)/g, '').replace(/^Cast di /, '').split(/ feat\. | & |, /)[0].trim();
    const titolo = c.titolo.replace(/\([^)]*\)/g, '').trim() || c.titolo;
    const film = (c.artista.match(/\(([^)]*)\)/) || [])[1];
    let risposte = 0, errore = 0;
    for (const q of [`track:${titolo} artist:${artista}`, `${artista} ${titolo}`, film ? `${titolo} ${film}` : titolo]) {
      // Niente "market=from_token": dal 2026 Spotify non lo gestisce più bene; vale comunque il paese dell'account.
      const r = await sp('GET', '/search?' + new URLSearchParams({ q, type: 'track', limit: '5' }));
      if (r.status === 401 || r.attesa) return undefined;
      if (!r.ok) { errore = r.status; continue; }
      risposte++;
      const t = (((await r.json()).tracks || {}).items || []).find((x) => x && x.uri);
      if (t) { spUri.set(i, t.uri); return t.uri; }
    }
    if (risposte) { spUri.set(i, null); return null; } // Spotify ha risposto ma la canzone non c'è
    // Spotify ha dato errore: non è colpa della canzone, lo dico e non la scarto
    const spiegazioni = {
      403: 'Spotify rifiuta il tuo account: nella dashboard dell’app apri Settings → User Management e aggiungi nome ed email del tuo account Spotify, poi ricollega Spotify.',
      400: 'Spotify non accetta la ricerca (errore 400).',
    };
    toast(spiegazioni[errore] || `Spotify non risponde (errore ${errore || 'di rete'}). Riprova.`, 9000);
    return undefined;
  }

  function spStato(suona, testo) {
    inPlay = suona;
    $('#disco').classList.toggle('gira', suona);
    $('#musica-stato').textContent = testo;
  }

  let spSaltiDiFila = 0;
  function spCanzoneMancante(i) {
    if (S.carta === i && S.fase === 'ascolto') {
      if (++spSaltiDiFila > 3) { // evita di consumare le richieste di Spotify pescando a raffica
        toast('Spotify non trova diverse canzoni di fila. Premi ▶ Suona per riprovare o gioca con YouTube.', 9000);
        spSaltiDiFila = 0;
        return;
      }
      avvisaTutti('Canzone non trovata su Spotify: ne pesco un’altra');
      nuovaCarta();
      aggiorna();
    }
  }

  function spSegui() {
    if (!S) return;
    if (S.fase === 'lobby' || S.fase === 'fine') {
      if (inPlay) { sp('PUT', '/me/player/pause'); spStato(false, 'Spotify'); }
      cartaCaricata = null;
      return;
    }
    if (S.carta !== cartaCaricata) {
      const i = cartaCaricata = S.carta;
      if (inPlay) sp('PUT', '/me/player/pause');
      spStato(false, 'Nuova canzone: premi Suona');
      spCerca(i).then((uri) => { if (uri === null && spUri.has(i)) spCanzoneMancante(i); });
    }
  }

  async function spSuona() {
    const i = S.carta;
    if (i == null || S.fase === 'lobby' || S.fase === 'fine') return;
    spStato(false, 'Carico…');
    const uri = await spCerca(i);
    if (!uri) { spStato(false, 'Spotify'); if (spUri.has(i)) spCanzoneMancante(i); return; }
    const corpo = { uris: [uri], position_ms: PARTENZA_SEC * 1000 };
    let r = await sp('PUT', '/me/player/play', corpo);
    if (r.status === 404) { // nessun dispositivo attivo: provo con quelli disponibili
      const d = await sp('GET', '/me/player/devices');
      const lista = d.ok ? (await d.json()).devices : [];
      const dev = lista.find((x) => x.is_active) || lista.find((x) => x.type === 'Smartphone') || lista[0];
      if (!dev) {
        spStato(false, 'Nessun dispositivo');
        toast('Apri l’app Spotify (su questo telefono o sulla cassa), fai partire una canzone qualsiasi, torna qui e premi di nuovo Suona.', 9000);
        return;
      }
      r = await sp('PUT', '/me/player/play?device_id=' + encodeURIComponent(dev.id), corpo);
    }
    if (r.ok) { spSaltiDiFila = 0; spStato(true, 'In riproduzione'); }
    else if (r.status === 403) { spStato(false, 'Spotify'); toast('Spotify non permette la riproduzione: serve un account Premium', 7000); }
    else if (r.attesa || r.status === 401) spStato(false, 'Spotify');
    else { spStato(false, 'Spotify'); toast('Spotify non risponde (errore ' + r.status + '). Riprova.'); }
  }

  function homeFonte() {
    document.querySelectorAll('[data-azione="fonte"]').forEach((b) => b.classList.toggle('primario', b.dataset.fonte === fonte));
    $('#spotify').hidden = fonte !== 'spotify';
    $('#sp-redirect').textContent = SP_REDIRECT;
    $('#sp-client').value = localStorage.getItem('cae-sp-client') || '';
    $('#sp-config').open = !localStorage.getItem('cae-sp-client');
    $('#sp-stato').textContent = spCollegato()
      ? '✅ Spotify collegato. Tieni aperta l’app Spotify su questo telefono o su una cassa. Attenzione: l’app Spotify mostra il titolo, non sbirciare!'
      : 'Serve un account Spotify Premium. Collegalo una volta sola e resta collegato.';
    document.querySelector('[data-azione="sp-collega"]').textContent = spCollegato() ? 'Ricollega Spotify' : 'Collega Spotify';
  }

  async function mantieniSchermoAcceso() {
    try { if ('wakeLock' in navigator) await navigator.wakeLock.request('screen'); } catch (e) { /* non supportato */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (ruolo === 'host' && S && S.fase !== 'lobby') mantieniSchermoAcceso();
    if (ruolo === 'ospite') riconnetti();
    if (peer && peer.disconnected && !peer.destroyed) peer.reconnect();
  });

  /* ---------------- OSPITE ---------------- */

  let conn = null, timerRiconnetti = null;

  function entra(cod) {
    ruolo = 'ospite';
    codice = cod;
    sessionStorage.setItem('cae-stanza', codice);
    apriGioco();
    $('#contenuto').innerHTML = '<p class="turno">Mi collego alla stanza…</p>';
    statoRete('Mi collego…');
    peer = new Peer(PEER_OPTS);
    peer.on('open', connetti);
    peer.on('disconnected', () => setTimeout(() => { if (!peer.destroyed) peer.reconnect(); }, 2000));
    peer.on('error', (e) => {
      if (e.type === 'peer-unavailable') { statoRete('Stanza non trovata, riprovo…'); riconnetti(); }
      else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(e.type)) { statoRete('Connessione assente'); riconnetti(); }
    });
  }

  function connetti() {
    if (conn && conn.open) return;
    if (!peer || peer.destroyed || peer.disconnected || !peer.open) return riconnetti();
    const c = peer.connect(PREFISSO + codice, { reliable: true });
    conn = c;
    c.on('open', () => {
      statoRete('Collegato', true);
      c.send({ tipo: 'entra', pid: mioPid, nome: localStorage.getItem('cae-nome') || 'Ospite' });
    });
    c.on('data', (d) => {
      if (d.tipo === 'stato') { V = d.stato; render(); }
      else if (d.tipo === 'avviso') toast(d.testo);
      else if (d.tipo === 'rifiuto') { ruolo = 'rifiutato'; peer.destroy(); $('#contenuto').innerHTML = `<p class="turno">${esc(d.testo)}</p><button class="btn pieno" onclick="location.href=location.pathname">Torna all'inizio</button>`; }
    });
    c.on('close', () => { if (ruolo === 'ospite') { statoRete('Riconnessione…'); riconnetti(); } });
    setTimeout(() => { if (conn === c && !c.open) { c.close(); riconnetti(); } }, 8000);
  }

  function riconnetti() {
    if (ruolo !== 'ospite' || timerRiconnetti) return;
    timerRiconnetti = setTimeout(() => {
      timerRiconnetti = null;
      if (peer && peer.disconnected && !peer.destroyed) peer.reconnect();
      connetti();
    }, 2500);
  }

  function invia(d) {
    if (conn && conn.open) conn.send(d);
    else toast('Non sei collegato: riprovo…');
  }

  /* ---------------- Disegno delle schermate ---------------- */

  const io = () => V.giocatori.find((g) => g.pid === mioPid);
  const nomeDi = (pid) => (V.giocatori.find((g) => g.pid === pid) || { nome: '?' }).nome;

  function etichettaSlot(carte, k) {
    if (!carte.length) return 'Qui';
    if (k === 0) return `Prima del ${carte[0].y}`;
    if (k === carte.length) return `Dopo il ${carte[carte.length - 1].y}`;
    return `Tra ${carte[k - 1].y} e ${carte[k].y}`;
  }

  function cartaHTML(c, extra = '') {
    return `<div class="carta ${extra}"><span class="anno">${c.y}</span><span class="info">${esc(c.t)}<br><small>${esc(c.a)}</small></span></div>`;
  }

  // Linea del tempo con i punti in cui si può mettere la carta.
  function lineaHTML(carte, o = {}) {
    let h = '<div class="linea">';
    for (let k = 0; k <= carte.length; k++) {
      const segno = o.segni && o.segni[k];
      const cls = ['slot'];
      if (o.sel === k) cls.push('scelto');
      if (segno) cls.push('segnato');
      const attivo = o.cliccabili && !(o.bloccati && o.bloccati.has(k));
      if (!attivo && !segno && !o.mostraVuoti) cls.push('piatto');
      const testo = segno || (o.sel === k ? `👉 ${etichettaSlot(carte, k)}` : etichettaSlot(carte, k));
      h += cls.includes('piatto')
        ? `<div class="slot piatto"></div>`
        : `<button class="${cls.join(' ')}" ${attivo ? `data-azione="slot" data-slot="${k}"` : 'disabled'}>${esc(testo)}</button>`;
      if (k < carte.length) h += cartaHTML(carte[k], o.evidenzia === k ? 'nuova' : '');
    }
    return h + '</div>';
  }

  function tavoloHTML() {
    const host = mioPid === V.hostPid;
    return `<section class="scatola tavolo"><h2>Tavolo</h2>${V.giocatori.map((g, i) => `
      <details data-pid="${esc(g.pid)}" ${aperti.has(g.pid) ? 'open' : ''}>
        <summary>
          <span class="pallino ${g.online ? '' : 'off'}"></span>
          <span class="nome">${i === V.turno && V.fase !== 'lobby' ? '<span class="attivo-segno">▶ </span>' : ''}${esc(g.nome)}${g.pid === mioPid ? ' (tu)' : ''}</span>
          <span>🃏 ${g.carte.length}/${V.obiettivo}</span><span>🪙 ${g.gettoni}</span>
        </summary>
        <div class="anni">${g.carte.map((c) => `<span title="${esc(c.t)} – ${esc(c.a)}">${c.y}</span>`).join('') || '<small>nessuna carta</small>'}</div>
        ${host && g.pid !== V.hostPid && !g.online ? `<button class="btn mini" data-azione="rimuovi" data-pid="${esc(g.pid)}">Togli dalla partita</button>` : ''}
      </details>`).join('')}</section>`;
  }

  function lobbyHTML() {
    const host = mioPid === V.hostPid;
    const link = location.origin + location.pathname + '?stanza=' + V.codice;
    return `
      <section class="scatola">
        <p class="piccolo" style="text-align:center">Codice stanza</p>
        <div class="codice-grande">${V.codice}</div>
        <p class="piccolo" style="text-align:center">Gli altri aprono questo stesso indirizzo e scrivono il codice, oppure usano il link.</p>
        <button class="btn pieno" data-azione="condividi" data-link="${esc(link)}">📤 Condividi il link</button>
      </section>
      <section class="scatola">
        <h2>Giocatori (${V.giocatori.length})</h2>
        <ul class="giocatori">${V.giocatori.map((g) => `<li><span class="pallino ${g.online ? '' : 'off'}"></span>${esc(g.nome)}${g.pid === V.hostPid ? ' 🎧' : ''}${g.pid === mioPid ? ' (tu)' : ''}</li>`).join('')}</ul>
        ${host ? `
          <label class="campo">Carte per vincere
            <select id="obiettivo">${[5, 8, 10, 12].map((n) => `<option ${n === obiettivoScelto ? 'selected' : ''}>${n}</option>`).join('')}</select>
          </label>
          <button class="btn primario pieno" data-azione="inizia" ${V.giocatori.length < 2 ? 'disabled' : ''}>
            ${V.giocatori.length < 2 ? 'Aspetta almeno un altro giocatore' : 'Inizia la partita'}</button>`
        : '<p class="piccolo">Aspetta che chi ha creato la stanza avvii la partita.</p>'}
      </section>`;
  }

  function ascoltoHTML() {
    const a = V.giocatori[V.turno];
    const mio = a.pid === mioPid;
    return `
      <div class="turno"><div class="chi ${mio ? 'mio' : ''}">${mio ? 'Tocca a te!' : 'Turno di ' + esc(a.nome)}</div>
        <p class="piccolo">${mio ? 'Ascolta e scegli dove va questa canzone nella tua linea del tempo.' : `Ascolta anche tu: quando ${esc(a.nome)} conferma avrai 15 secondi per lanciare una sfida.`}</p></div>
      <div class="misteriosa">?</div>
      ${mio ? `
        ${lineaHTML(a.carte, { cliccabili: true, sel: selSlot, mostraVuoti: true })}
        <button class="btn primario pieno" data-azione="conferma" ${selSlot == null ? 'disabled' : ''}>Conferma la posizione</button>
        <button class="btn pieno" data-azione="salta" ${a.gettoni < 1 ? 'disabled' : ''}>⏭ Salta canzone (1 🪙)</button>`
      : `<h2>Linea del tempo di ${esc(a.nome)}</h2>${lineaHTML(a.carte, { mostraVuoti: true })}`}`;
  }

  function sfidaHTML() {
    const a = V.giocatori[V.turno];
    const me = io();
    const mio = a.pid === mioPid;
    const giaAgito = V.sfide.some((s) => s.pid === mioPid) || V.passati.includes(mioPid);
    const possoSfidare = !mio && me.gettoni > 0 && !giaAgito;
    const segni = { [V.posizione]: `📍 Scelta di ${a.nome}` };
    V.sfide.forEach((s) => { segni[s.slot] = `⚔️ Sfida di ${nomeDi(s.pid)}`; });
    const bloccati = new Set([V.posizione, ...V.sfide.map((s) => s.slot)]);
    if (selSlot != null && bloccati.has(selSlot)) selSlot = null;
    return `
      <div class="turno"><div class="conto">${V.restante}s</div>
        <p class="piccolo">${mio ? 'Gli altri possono sfidarti…' : possoSfidare ? `Pensi che ${esc(a.nome)} abbia sbagliato? Scegli un altro punto e sfida!` : 'In attesa delle sfide…'}</p></div>
      <div class="misteriosa">?</div>
      ${lineaHTML(a.carte, { cliccabili: possoSfidare, sel: selSlot, segni, bloccati, mostraVuoti: true })}
      ${possoSfidare ? `<div class="riga" style="margin-top:.6rem">
        <button class="btn primario" data-azione="sfida" ${selSlot == null ? 'disabled' : ''}>⚔️ Sfida (1 🪙)</button>
        <button class="btn" data-azione="passa">Passo</button></div>` : ''}`;
  }

  function rivelazioneHTML() {
    const a = V.giocatori[V.turno];
    const mio = a.pid === mioPid;
    const host = mioPid === V.hostPid;
    const c = V.carta;
    let esito;
    if (V.esito.ok) esito = `<div class="esito ok">✅ Giusto! ${mio ? 'La carta è tua' : esc(a.nome) + ' tiene la carta'}</div>`;
    else if (V.esito.vincitore) esito = `<div class="esito ko">❌ Sbagliato… ⚔️ ${V.esito.vincitore === mioPid ? 'Hai rubato tu la carta!' : esc(nomeDi(V.esito.vincitore)) + ' ruba la carta'}</div>`;
    else esito = `<div class="esito ko">❌ Sbagliato! La carta va scartata</div>`;
    const carte = a.carte;
    const idx = V.esito.ok ? a.carte.findIndex((x) => x.y === c.y && x.t === c.t) : -1;
    return `
      <div class="svelata"><div class="anno">${c.y}</div><div class="titolo">${esc(c.t)}</div><div>${esc(c.a)}</div></div>
      ${esito}
      <section class="scatola bonus"><h2>🎤 Chi ha indovinato titolo e artista?</h2>
        <p class="piccolo">Tocca il nome per dare 1 🪙 (massimo ${MAX_GETTONI}). Tocca di nuovo per toglierlo.</p>
        <div class="riga">${V.giocatori.map((g) => {
          const dato = V.bonus.includes(g.pid);
          return `<button class="btn mini ${dato ? 'primario' : ''}" data-azione="bonus" data-pid="${esc(g.pid)}" ${!dato && g.gettoni >= MAX_GETTONI ? 'disabled' : ''}>${dato ? '✓ ' : ''}${esc(g.nome)}</button>`;
        }).join('')}</div></section>
      ${mio || host ? '<button class="btn primario pieno" data-azione="prossimo">Prossimo turno ➜</button>' : `<p class="piccolo" style="text-align:center">Aspetta che ${esc(a.nome)} passi al prossimo turno.</p>`}
      <h2 style="margin-top:1rem">Linea del tempo di ${esc(a.nome)}</h2>
      ${lineaHTML(carte, { evidenzia: idx })}`;
  }

  function fineHTML() {
    const host = mioPid === V.hostPid;
    const nomi = V.vincitori.map(nomeDi).map(esc).join(' e ');
    const classifica = [...V.giocatori].sort((x, y) => y.carte.length - x.carte.length);
    return `
      <div class="turno"><div class="disco grande"></div><div class="chi mio">🏆 Vince ${nomi}!</div></div>
      <section class="scatola"><h2>Classifica</h2><ol>${classifica.map((g) => `<li>${esc(g.nome)}: ${g.carte.length} carte</li>`).join('')}</ol></section>
      ${host ? '<button class="btn primario pieno" data-azione="nuova">Nuova partita con gli stessi giocatori</button>' : '<p class="piccolo" style="text-align:center">Chi ha creato la stanza può avviare una nuova partita.</p>'}`;
  }

  function render() {
    if (!V) return;
    const chiave = V.fase + ':' + V.contatore;
    if (chiave !== chiaveFase) { chiaveFase = chiave; selSlot = null; }
    const corpo = { lobby: lobbyHTML, ascolto: ascoltoHTML, sfida: sfidaHTML, rivelazione: rivelazioneHTML, fine: fineHTML }[V.fase]();
    $('#contenuto').innerHTML = corpo + (V.fase === 'lobby' ? '' : tavoloHTML());
  }

  /* ---------------- Clic ---------------- */

  document.addEventListener('click', async (ev) => {
    const el = ev.target.closest('[data-azione]');
    if (!el) return;
    const az = el.dataset.azione;
    switch (az) {
      case 'regole': $('#regole').showModal(); break;
      case 'chiudi-regole': $('#regole').close(); break;
      case 'crea': {
        const n = nomeInserito();
        if (!n) break;
        if (fonte === 'spotify' && !spCollegato()) { toast('Collega prima Spotify, oppure scegli YouTube'); break; }
        creaStanza(n);
        break;
      }
      case 'riprendi':
        if (fonte === 'spotify' && !spCollegato()) { toast('Collega prima Spotify, oppure scegli YouTube'); break; }
        creaStanza(null, JSON.parse(localStorage.getItem('cae-host')));
        break;
      case 'fonte': fonte = el.dataset.fonte; localStorage.setItem('cae-fonte', fonte); homeFonte(); break;
      case 'sp-collega': spCollega(); break;
      case 'entra': {
        const n = nomeInserito();
        const c = $('#codice').value.trim().toUpperCase();
        if (!n) break;
        if (!/^[A-Z]{4}$/.test(c)) { toast('Il codice è di 4 lettere'); break; }
        entra(c);
        break;
      }
      case 'condividi': {
        const link = el.dataset.link;
        if (navigator.share) { try { await navigator.share({ title: 'Che anno era?', text: `Entra nella stanza ${V.codice}`, url: link }); } catch (e) { /* annullato */ } }
        else { try { await navigator.clipboard.writeText(link); toast('Link copiato'); } catch (e) { prompt('Copia questo link', link); } }
        break;
      }
      case 'play':
        if (musica === 'spotify') spSuona();
        else if (yt && ytPronto) yt.playVideo();
        break;
      case 'pausa':
        if (musica === 'spotify') { sp('PUT', '/me/player/pause'); spStato(false, 'In pausa'); }
        else if (yt && ytPronto) yt.pauseVideo();
        break;
      case 'daccapo':
        if (musica === 'spotify') spSuona();
        else if (yt && ytPronto) { yt.seekTo(PARTENZA_SEC, true); yt.playVideo(); }
        break;
      case 'slot': selSlot = Number(el.dataset.slot); render(); break;
      case 'inizia': fai({ tipo: 'inizia', obiettivo: Number($('#obiettivo').value) }); break;
      case 'conferma': if (selSlot != null) fai({ tipo: 'conferma', slot: selSlot }); break;
      case 'sfida': if (selSlot != null) fai({ tipo: 'sfida', slot: selSlot }); break;
      case 'bonus': fai({ tipo: 'bonus', pid: el.dataset.pid }); break;
      case 'rimuovi': if (confirm('Togliere questo giocatore dalla partita?')) fai({ tipo: 'rimuovi', pid: el.dataset.pid }); break;
      default: fai({ tipo: az });
    }
  });

  document.addEventListener('toggle', (ev) => {
    const d = ev.target;
    if (d.tagName !== 'DETAILS' || !d.dataset.pid) return;
    if (d.open) aperti.add(d.dataset.pid); else aperti.delete(d.dataset.pid);
  }, true);
  document.addEventListener('change', (ev) => {
    if (ev.target.id === 'obiettivo') obiettivoScelto = Number(ev.target.value);
  });

  /* ---------------- Avvio ---------------- */

  homeFonte();
  spRitorno().then(homeFonte);
  $('#nome').value = localStorage.getItem('cae-nome') || '';
  const dallUrl = new URLSearchParams(location.search).get('stanza');
  $('#codice').value = (dallUrl || '').toUpperCase().slice(0, 4);
  try {
    const salvato = JSON.parse(localStorage.getItem('cae-host') || 'null');
    if (salvato && Date.now() - salvato.ts < 12 * 3600e3 && salvato.S.fase !== 'lobby' && (!dallUrl || dallUrl === salvato.codice)) {
      $('#riprendi').innerHTML = `<button class="btn pieno" data-azione="riprendi">↩ Riprendi la tua partita ${esc(salvato.codice)}</button>`;
    }
  } catch (e) { /* niente da riprendere */ }
  // Chi ricarica la pagina durante una partita rientra da solo.
  if (dallUrl && sessionStorage.getItem('cae-stanza') === dallUrl.toUpperCase() && $('#nome').value) entra(dallUrl.toUpperCase());
  if (typeof Peer === 'undefined') toast('Impossibile caricare il gioco: controlla la connessione internet', 8000);
})();
