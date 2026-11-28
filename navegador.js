/*
 * RoMa · Gastos — ajustes de la lógica para el navegador.
 * Se carga DESPUÉS de logica.js y reemplaza solo lo que en Apps Script usa Drive, correos o la planilla.
 */

/** Importar un Excel del banco: el navegador ya lo leyó (excel.js) y manda sus hojas como tablas. */
function apiImportarArchivo(archivo) {
  const u = usuario_();
  let res = null;
  for (const valores of (archivo.hojas || [])) { res = parsearCartola(valores, TZ); if (res) break; }
  if (!res) throw new Error('No reconocí el formato de "' + archivo.nombre + '". ¿Es la descarga original del banco?');
  const persona = res.persona || archivo.persona || u.persona;
  return guardarImportados_(res.movimientos, persona, res.fuente, res.tipo, u, archivo.nombre);
}

/** El resumen del mes (hoja "RoMa NOV26") lo escribe el Apps Script de la planilla en su próxima pasada. */
function escribirResumenMes_(mes, D) { return 'PENDIENTE'; }

/** El correo de cierre también lo manda el Apps Script: aquí solo se deja anotado. */
function enviarResumenMes_(mes, D, quien) {
  const t = leer_(HOJA.CIE, CAB.CIE);
  const i = t.filas.findIndex(f => String(f.MES) === mes);
  if (i >= 0) { t.filas[i].HOJA_RESUMEN = 'PENDIENTE+CORREO'; guardarFilas_(t, [i]); }
}

/** Respaldo: devuelve todas las tablas para descargarlas como archivo. */
function apiRespaldarAhora() {
  usuario_();
  const o = { app: 'RoMa · Gastos', fecha: ahora_(), hojas: {} };
  Object.keys(HOJA).forEach(k => { o.hojas[HOJA[k]] = leer_(HOJA[k], CAB[k]).filas; });
  return o;
}

function respaldoSemanal() { return apiRespaldarAhora(); }
function recordatorioSemanal() { /* lo hace el Apps Script */ }
