/*
 * RoMa · Gastos — plataforma del navegador
 * ----------------------------------------
 * La lógica de la app (logica.js) es la misma que corre en Apps Script. Este archivo imita, en memoria,
 * las partes de Apps Script que usa: hojas (SpreadsheetApp), usuario (Session), fechas (Utilities), etc.
 * Las hojas en memoria se llenan desde Firestore y cada cambio se guarda en Firestore (ver sync.js).
 */
(function (G) {
  'use strict';

  /* ---------- hojas en memoria ---------- */
  function colNum(a) { let n = 0; for (const ch of a.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n; }
  class Rango {
    constructor(sh, r, c, nr, nc) { this.sh = sh; this.r = r; this.c = c; this.nr = nr; this.nc = nc; }
    getValues() {
      const out = [];
      for (let i = 0; i < this.nr; i++) {
        const fila = this.sh.d[this.r - 1 + i] || [], row = [];
        for (let j = 0; j < this.nc; j++) { const v = fila[this.c - 1 + j]; row.push(v === undefined || v === null ? '' : v); }
        out.push(row);
      }
      return out;
    }
    getDisplayValues() { return this.getValues().map(r => r.map(String)); }
    setValues(v) {
      v.forEach((row, i) => row.forEach((x, j) => {
        const R = this.r - 1 + i;
        this.sh.d[R] = this.sh.d[R] || [];
        let y = x;
        if (typeof y === 'string' && y.charAt(0) === "'") y = y.slice(1);   // como en Sheets: el apóstrofo solo fuerza texto
        this.sh.d[R][this.c - 1 + j] = y;
      }));
      this.sh.cambio = true;
      return this;
    }
    setValue(x) { return this.setValues([[x]]); }
    getValue() { return this.getValues()[0][0]; }
    clearContent() {
      for (let i = 0; i < this.nr; i++) { const R = this.r - 1 + i; if (this.sh.d[R]) for (let j = 0; j < this.nc; j++) this.sh.d[R][this.c - 1 + j] = ''; }
      this.sh.recortar(); this.sh.cambio = true; return this;
    }
  }
  ['setNumberFormat', 'setFontWeight', 'setBackground', 'setFontColor', 'clearDataValidations', 'setFontSize',
    'setHorizontalAlignment', 'setBorder', 'setWrap', 'merge', 'setDataValidation'].forEach(k => { Rango.prototype[k] = function () { return this; }; });

  class Hoja {
    constructor(nombre) { this.nombre = nombre; this.d = []; this.cambio = false; }
    recortar() { while (this.d.length && (this.d[this.d.length - 1] || []).every(v => v === '' || v === undefined || v === null)) this.d.pop(); }
    getName() { return this.nombre; }
    getLastRow() { this.recortar(); return this.d.length; }
    getMaxRows() { return Math.max(1000, this.d.length + 100); }
    getMaxColumns() { return 30; }
    getRange(a, b, c, d) {
      if (typeof a === 'string') {
        const m = a.match(/^([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/);
        const c1 = colNum(m[1]), r1 = m[2] ? +m[2] : 1, c2 = m[3] ? colNum(m[3]) : c1, r2 = m[4] ? +m[4] : (m[2] ? r1 : 1000);
        return new Rango(this, r1, c1, r2 - r1 + 1, c2 - c1 + 1);
      }
      return new Rango(this, a, b, c || 1, d || 1);
    }
    getDataRange() { const n = this.getLastRow(); const w = Math.max(1, ...this.d.map(r => (r || []).length)); return new Rango(this, 1, 1, Math.max(n, 1), w); }
    deleteRow(r) { this.d.splice(r - 1, 1); this.cambio = true; }
    setFrozenRows() {} autoResizeColumns() {} setColumnWidth() {} hideSheet() {} showSheet() {}
  }
  const hojas = {};
  const libro = {
    getSheetByName: n => hojas[n] || null,
    insertSheet: n => (hojas[n] = new Hoja(n)),
    deleteSheet: sh => { delete hojas[sh.nombre]; },
    getSheets: () => Object.values(hojas),
    getSpreadsheetTimeZone: () => 'America/Santiago',
    getUrl: () => '',
  };

  /* ---------- fechas ---------- */
  const fmtCache = {};
  function partes(d, tz) {
    const k = tz || 'America/Santiago';
    const f = fmtCache[k] || (fmtCache[k] = new Intl.DateTimeFormat('en-CA', { timeZone: k, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }));
    const o = {}; f.formatToParts(d).forEach(p => { o[p.type] = p.value; });
    return o;
  }
  function formatDate(d, tz, fmt) {
    const p = partes(d instanceof Date ? d : new Date(d), tz);
    return fmt.replace(/yyyy|MM|dd|HH|mm|ss/g, t => ({ yyyy: p.year, MM: p.month, dd: p.day, HH: p.hour, mm: p.minute, ss: p.second }[t]));
  }
  function uuid() {
    if (G.crypto && G.crypto.randomUUID) return G.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }

  /* ---------- caché (en memoria; la lógica la usa para no releer) ---------- */
  const cache = new Map();
  const scriptCache = {
    get: k => cache.has(k) ? cache.get(k) : null, put: (k, v) => cache.set(k, v), remove: k => cache.delete(k),
    getAll: ks => { const o = {}; ks.forEach(k => { if (cache.has(k)) o[k] = cache.get(k); }); return o; },
    putAll: o => Object.keys(o).forEach(k => cache.set(k, o[k])),
  };

  /* ---------- usuario ---------- */
  let email = '';

  G.SpreadsheetApp = { getActive: () => libro, getActiveSpreadsheet: () => libro, flush() {} };
  G.Session = { getActiveUser: () => ({ getEmail: () => email }), getEffectiveUser: () => ({ getEmail: () => email }) };
  G.LockService = { getDocumentLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} }) };
  // en el navegador la caché de la lógica no sirve: los datos ya están en memoria (se pasan directo)
  G.CacheService = { getScriptCache: () => ({ get: () => null, put() {}, remove() {}, getAll: () => ({}), putAll() {} }) };
  G.Utilities = { formatDate: formatDate, getUuid: uuid, sleep() {} };
  G.ScriptApp = { getService: () => ({ getUrl: () => (G.location ? G.location.href.split('#')[0] : '') }) };
  G.MailApp = { sendEmail() { /* los correos los manda el Apps Script de la planilla */ } };

  /** Para sync.js */
  G.RoMaPlataforma = {
    hojas: hojas,
    Hoja: Hoja,
    fijarUsuario(e) { email = String(e || '').toLowerCase(); },
    usuario: () => email,
    hoja(nombre, cab) {                     // crea la hoja con su encabezado si no existe
      const sh = hojas[nombre] || (hojas[nombre] = new Hoja(nombre));
      if (!sh.d.length) sh.d.push(cab.slice());
      return sh;
    },
    formatDate: formatDate,
    _cache: scriptCache,
  };
})(typeof window !== 'undefined' ? window : globalThis);
