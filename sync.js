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
      const o = { _n: orden.get(id) }; CAB.MOV.forEach((c, i) => { o[c] = f[i]; });
      ops.push(['set', db.collection('mov').doc(idDoc(id)), o]);
      base.mov.set(id, j);
    });
    Array.from(base.mov.keys()).forEach(id => {
      if (actual.has(id)) return;
      ops.push(['delete', db.collection('mov').doc(idDoc(id))]);
      base.mov.delete(id);
    });
    TABLAS.forEach(k => {
      const j = JSON.stringify(filasTabla(k).map(r => normFila(r, CAB[k].length)));
      if (base.tablas[k] === j) return;
      ops.push(['set', db.collection('tablas').doc(HOJA[k]), { cab: CAB[k], filas: j, por: P().usuario(), cuando: new Date().toISOString() }]);
      base.tablas[k] = j;
    });
    if (!ops.length) return Promise.resolve(0);
    const lotes = [];
    for (let i = 0; i < ops.length; i += 400) {
      const b = db.batch();
      ops.slice(i, i + 400).forEach(o => o[0] === 'set' ? b.set(o[1], o[2]) : b.delete(o[1]));
      lotes.push(b.commit());
    }
    S.pendientes++; aviso();
    const fin = Promise.all(lotes).then(() => ops.length).catch(e => {
      if (S.alEstado) S.alEstado('error', /permission/i.test(e.code || e.message) ? 'Firebase rechazó el cambio: tu correo no tiene permiso.' : 'No se pudo guardar: ' + (e.message || e));
      throw e;
    }).finally(() => { S.pendientes--; aviso(); });
    fin.catch(() => {});
    return fin;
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
  });
  G.RoMaSync = S;
})(typeof window !== 'undefined' ? window : globalThis);
