/*
 * RoMa · Gastos — sincronización con Firestore.
 *
 * Datos en Firestore:
 *   mov/{id}        un documento por movimiento (columnas de la hoja Movimientos + _n para el orden)
 *   tablas/{Hoja}   Reglas, Fijos, Saldos, Config, Cierres y Presupuestos: { cab, filas (JSON), por, cuando }
 *
 * Al abrir, las hojas en memoria se llenan con lo que hay en Firestore (o en el teléfono si no hay señal).
 * Después de cada acción, se comparan las hojas con lo último sincronizado y solo se escriben las diferencias.
 * Los cambios de la otra persona llegan solos (onSnapshot).
 */
(function (G) {
  'use strict';
  const P = () => G.RoMaPlataforma;
  const TABLAS = ['REG', 'FIJ', 'SAL', 'CFG', 'CIE', 'PRE'];
  const idDoc = id => encodeURIComponent(String(id)).replace(/\./g, '%2E');
  const limpio = v => v === undefined || v === null ? '' : (v instanceof Date ? P().formatDate(v, 'America/Santiago', 'yyyy-MM-dd HH:mm') : v);

  let db = null, auth = null;
  let base = { mov: new Map(), tablas: {} };           // último estado sincronizado (JSON por fila / por tabla)
  const orden = new Map();                            // id → _n
  let maxN = 0;
  let recibido = { mov: false, tablas: false };
  let resolverListo, cancelar = [];
  const listo = new Promise(r => { resolverListo = r; });
  const S = {
    listo,
    alCambiar: null,         // (detalle) => la interfaz decide si redibuja
    alEstado: null,          // ('sin-conexion' | 'guardando' | 'guardado' | 'error', mensaje)
    pendientes: 0,
  };

  /* ---------- hojas en memoria ---------- */
  function hojaMov() { return P().hoja(HOJA.MOV, CAB.MOV); }
  function filasMov() { const sh = hojaMov(); return sh.d.slice(1).filter(r => r && String(r[0] || '') !== ''); }
  function filasTabla(k) { const sh = P().hoja(HOJA[k], CAB[k]); return sh.d.slice(1).filter(r => r && r.some(v => v !== '' && v !== undefined && v !== null)); }
  function normFila(r, n) { const o = []; for (let j = 0; j < n; j++) o.push(limpio(r[j])); return o; }

  function reconstruirMov(docs) {
    const filas = docs.slice().sort((a, b) => (a._n || 0) - (b._n || 0) || (String(a.ID) < String(b.ID) ? -1 : 1))
      .map(d => CAB.MOV.map(c => limpio(d[c])));
    const sh = hojaMov();
    sh.d = [CAB.MOV.slice()].concat(filas);
    return filas;
  }

  /* ---------- recibir de Firestore ---------- */
  const docsMov = new Map();
  function alRecibirMov(snap) {
    snap.docChanges().forEach(ch => {
      const d = ch.doc.data();
      if (ch.type === 'removed') { docsMov.delete(ch.doc.id); orden.delete(String(d.ID)); }
      else { docsMov.set(ch.doc.id, d); orden.set(String(d.ID), d._n || 0); if ((d._n || 0) > maxN) maxN = d._n || 0; }
    });
    const antes = JSON.stringify(filasMov().map(r => normFila(r, CAB.MOV.length)));
    const filas = reconstruirMov(Array.from(docsMov.values()));
    base.mov = new Map(filas.map(r => [String(r[0]), JSON.stringify(r)]));
    limpiarCache_(HOJA.MOV);
    const cambio = recibido.mov && antes !== JSON.stringify(filas);
    if (!(snap.metadata.fromCache && snap.empty)) { recibido.mov = true; revisarListo(); }   // primera vez sin datos guardados: esperar al servidor
    if (cambio && S.alCambiar) S.alCambiar({ hoja: HOJA.MOV, local: snap.metadata.hasPendingWrites });
  }
  function alRecibirTablas(snap) {
    let cambio = false;
    snap.docChanges().forEach(ch => {
      const nombre = ch.doc.id, k = TABLAS.find(x => HOJA[x] === nombre);
      if (!k) return;
      const sh = P().hoja(HOJA[k], CAB[k]);
      const antes = JSON.stringify(filasTabla(k).map(r => normFila(r, CAB[k].length)));
      let filas = [];
      if (ch.type !== 'removed') {
        const d = ch.doc.data();
        try { filas = JSON.parse(d.filas || '[]'); } catch (e) { filas = []; }
        const cab = d.cab || CAB[k];
        filas = filas.map(r => CAB[k].map(c => { const j = cab.indexOf(c); return j >= 0 ? limpio(r[j]) : ''; }));
      }
      sh.d = [CAB[k].slice()].concat(filas);
      base.tablas[k] = JSON.stringify(filas);
      limpiarCache_(HOJA[k]);
      if (recibido.tablas && antes !== base.tablas[k]) cambio = true;
    });
    if (!(snap.metadata.fromCache && snap.empty)) { recibido.tablas = true; revisarListo(); }
    if (cambio && S.alCambiar) S.alCambiar({ hoja: 'tablas', local: snap.metadata.hasPendingWrites });
  }
  function revisarListo() {
    if (recibido.mov && recibido.tablas) {
      TABLAS.forEach(k => { P().hoja(HOJA[k], CAB[k]); if (base.tablas[k] === undefined) base.tablas[k] = '[]'; });
      resolverListo();
    }
  }

  /* ---------- enviar a Firestore ---------- */
  /** Compara las hojas en memoria con lo último sincronizado y escribe solo lo que cambió. */
  function guardar() {
    if (!db) return Promise.resolve(0);
    const ops = [];
    const actual = new Map();
    filasMov().forEach(r => { const f = normFila(r, CAB.MOV.length); actual.set(String(f[0]), f); });
    actual.forEach((f, id) => {
      const j = JSON.stringify(f);
      if (base.mov.get(id) === j) return;
      if (!orden.has(id)) orden.set(id, ++maxN);
      const o = { _n: orden.get(id), _t: marcaHora() }; CAB.MOV.forEach((c, i) => { o[c] = f[i]; });   // _t: para que la planilla copie solo lo cambiado
      ops.push(['set', db.collection('mov').doc(idDoc(id)), o]);
      base.mov.set(id, j);
    });
    Array.from(base.mov.keys()).forEach(id => {
      if (actual.has(id)) return;
      ops.push(['delete', db.collection('mov').doc(idDoc(id))]);
      base.mov.delete(id);
    });
    // Reglas, Fijos, Pagos, etc. se guardan como un bloque: se escriben con una transacción que mezcla
    // lo que la otra persona haya cambiado entretanto (así nadie pisa el cambio del otro).
    const tablas = [];
    TABLAS.forEach(k => {
      const j = JSON.stringify(filasTabla(k).map(r => normFila(r, CAB[k].length)));
      if (base.tablas[k] !== j) tablas.push({ k, b: base.tablas[k] || '[]', l: j });
    });
    if (!ops.length && !tablas.length) return Promise.resolve(0);
    const lotes = [];
    for (let i = 0; i < ops.length; i += 400) {
      const b = db.batch();
      ops.slice(i, i + 400).forEach(o => o[0] === 'set' ? b.set(o[1], o[2]) : b.delete(o[1]));
      lotes.push(b.commit());
    }
    tablas.forEach(t => { base.tablas[t.k] = t.l; lotes.push(guardarTabla(t)); });
    S.pendientes++; aviso();
    const fin = Promise.all(lotes).then(() => ops.length + tablas.length).catch(e => {
      if (S.alEstado) S.alEstado('error', /permission/i.test(e.code || e.message) ? 'Firebase rechazó el cambio: tu correo no tiene permiso.' : 'No se pudo guardar: ' + (e.message || e));
      throw e;
    }).finally(() => { S.pendientes--; aviso(); });
    fin.catch(() => {});
    return fin;
  }
  function marcaHora() {
    const FV = G.firebase && G.firebase.firestore && G.firebase.firestore.FieldValue;
    return FV && FV.serverTimestamp ? FV.serverTimestamp() : new Date().toISOString();
  }
  /** Mezcla de a tres: lo que yo cambié (base → local) se aplica sobre lo que hay ahora en el servidor. */
  function mezclar(b, l, r) {
    const res = r.slice(), J = x => JSON.stringify(x);
    const quitar = x => { const i = res.findIndex(y => J(y) === J(x)); if (i >= 0) { res.splice(i, 1); return i; } return -1; };
    if (b.length === l.length) {                     // filas editadas: se reemplazan en su lugar
      b.forEach((x, i) => {
        if (J(x) === J(l[i])) return;
        const p = quitar(x);
        if (p >= 0) res.splice(p, 0, l[i]); else res.push(l[i]);
      });
      return res;
    }
    const cuenta = a => a.reduce((m, x) => m.set(J(x), (m.get(J(x)) || 0) + 1), new Map());
    const cb = cuenta(b), cl = cuenta(l);
    b.forEach(x => { const k = J(x); if ((cl.get(k) || 0) < (cb.get(k) || 0)) { cb.set(k, cb.get(k) - 1); quitar(x); } });   // borradas
    const cb2 = cuenta(b);
    l.forEach(x => { const k = J(x); if ((cb2.get(k) || 0) > 0) cb2.set(k, cb2.get(k) - 1); else res.push(x); });          // nuevas
    return res;
  }
  function guardarTabla(t) {
    const ref = db.collection('tablas').doc(HOJA[t.k]);
    const doc = filas => ({ cab: CAB[t.k], filas, por: P().usuario(), cuando: new Date().toISOString() });
    if (!db.runTransaction || (G.navigator && G.navigator.onLine === false)) {      // sin conexión: se escribe y se sincroniza después
      const b = db.batch(); b.set(ref, doc(t.l)); return b.commit();
    }
    return db.runTransaction(tx => tx.get(ref).then(snap => {
      const d = snap.exists ? snap.data() : null;
      let remoto = [];
      if (d) {
        try { remoto = JSON.parse(d.filas || '[]'); } catch (e) {}
        const cab = d.cab || CAB[t.k];
        remoto = remoto.map(r => CAB[t.k].map(c => { const j = cab.indexOf(c); return j >= 0 ? limpio(r[j]) : ''; }));
      }
      const final = !d || JSON.stringify(remoto) === t.b ? t.l : JSON.stringify(mezclar(JSON.parse(t.b), JSON.parse(t.l), remoto));
      tx.set(ref, doc(final));
      return final;
    })).catch(e => {
      if (/permission/i.test(e.code || e.message)) throw e;
      const b = db.batch(); b.set(ref, doc(t.l)); return b.commit().then(() => t.l);   // sin conexión real: queda en cola
    }).then(final => {
      if (final === t.l) return;
      // hubo cambios del otro: se deja la tabla mezclada en memoria y se avisa para redibujar
      const sh = P().hoja(HOJA[t.k], CAB[t.k]);
      sh.d = [CAB[t.k].slice()].concat(JSON.parse(final));
      base.tablas[t.k] = final;
      limpiarCache_(HOJA[t.k]);
      if (S.alCambiar) S.alCambiar({ hoja: 'tablas', local: false });
    });
  }
  function aviso() {
    if (!S.alEstado) return;
    if (S.pendientes > 0) S.alEstado(G.navigator && G.navigator.onLine === false ? 'sin-conexion' : 'guardando');
    else S.alEstado('guardado');
  }

  /** Si una acción falla a la mitad, se vuelve a lo último sincronizado. */
  function revertir() {
    reconstruirMov(Array.from(docsMov.values()));
    TABLAS.forEach(k => { const sh = P().hoja(HOJA[k], CAB[k]); let f = []; try { f = JSON.parse(base.tablas[k] || '[]'); } catch (e) {} sh.d = [CAB[k].slice()].concat(f); });
    // lo que ya se había marcado como enviado se vuelve a comparar contra lo que hay
    base.mov = new Map(filasMov().map(r => { const f = normFila(r, CAB.MOV.length); return [String(f[0]), JSON.stringify(f)]; }));
    limpiarCacheTodo_();
  }

  /* ---------- conexión y sesión ---------- */
  function iniciar(config) {
    G.firebase.initializeApp(config);
    auth = G.firebase.auth();
    db = G.firebase.firestore();
    try { db.enablePersistence({ synchronizeTabs: true }).catch(() => {}); } catch (e) {}
    return auth;
  }
  function escuchar() {
    cancelar.forEach(f => f()); cancelar = [];
    const err = e => { if (S.alEstado) S.alEstado('error', /permission/i.test(e.code || e.message) ? 'Tu correo no tiene permiso para ver los datos. Revisa las reglas de Firestore.' : (e.message || String(e))); };
    cancelar.push(db.collection('mov').onSnapshot({ includeMetadataChanges: false }, alRecibirMov, err));
    cancelar.push(db.collection('tablas').onSnapshot({ includeMetadataChanges: false }, alRecibirTablas, err));
  }

  Object.assign(S, {
    iniciar, escuchar, guardar, revertir,
    entrar: (email, clave) => auth.signInWithEmailAndPassword(email, clave),
    salir: () => auth.signOut(),
    _db: () => db,
    _base: () => base,
    _mezclar: mezclar,
  });
  G.RoMaSync = S;
})(typeof window !== 'undefined' ? window : globalThis);
