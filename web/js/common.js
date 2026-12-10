import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY, PUBLIC_WEB_URL } from '../config.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const money = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

export function qtyText(qty, unit) {
  const q = Number(qty);
  if (unit === 'kg') return q < 1 ? `${Math.round(q * 1000)} g` : `${+q.toFixed(3)} kg`;
  return `${+q.toFixed(3)} ${unit}`;
}

export function toast(msg, kind = 'ok') {
  let box = $('#toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.textContent = msg;
  box.appendChild(t);
  setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3000);
}

// Turn a Supabase/Postgres error into a short message for shop staff.
export function errMsg(e) {
  const m = (e && (e.message || e.error_description)) || String(e);
  return m.replace(/^.*?ERROR:\s*/, '').replace(/\s*CONTEXT:.*$/s, '');
}

export async function rpc(name, args) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw new Error(errMsg(error));
  return data;
}

export function cleanMobile(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  return d;
}
export const validMobile = m => /^[6-9]\d{9}$/.test(cleanMobile(m));

export function upiLink({ upi_id, upi_name, amount, note }) {
  const p = new URLSearchParams({ pa: upi_id, pn: upi_name || 'Koodai', am: Number(amount).toFixed(2), cu: 'INR', tn: note || '' });
  return 'upi://pay?' + p.toString();
}

// Web address for public pages (store, group orders), also correct inside the Android app.
export function publicUrl(page) {
  let base = PUBLIC_WEB_URL;
  if (!base) {
    const isWeb = /^https?:$/.test(location.protocol) && !/^(localhost|127\.)/.test(location.hostname);
    base = isWeb ? location.href.replace(/[^/]*([?#].*)?$/, '') : '';
  }
  if (base && !base.endsWith('/')) base += '/';
  return base + page;
}

export function haversineKm(a, b) {
  const R = 6371, toR = d => d * Math.PI / 180;
  const dLat = toR(b.lat - a.lat), dLng = toR(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

export function store(key, val) {
  try {
    if (val === undefined) return JSON.parse(localStorage.getItem(key) || 'null');
    localStorage.setItem(key, JSON.stringify(val));
  } catch { return null; }
}

export function fmtDate(d, withTime = true) {
  const dt = new Date(d);
  return dt.toLocaleString('en-IN', withTime ? { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: 'short', year: 'numeric' });
}

export function downloadFile(name, content, type = 'text/csv') {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function toCSV(rows, cols) {
  const q = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return '﻿' + [cols.map(c => q(c.label)).join(','), ...rows.map(r => cols.map(c => q(typeof c.get === 'function' ? c.get(r) : r[c.key])).join(','))].join('\n');
}

// Excel opens this HTML table as a spreadsheet (.xls), no library needed.
export function toExcel(rows, cols) {
  const h = cols.map(c => `<th>${esc(c.label)}</th>`).join('');
  const b = rows.map(r => '<tr>' + cols.map(c => `<td>${esc(typeof c.get === 'function' ? c.get(r) : r[c.key])}</td>`).join('') + '</tr>').join('');
  return `<html><head><meta charset="utf-8"></head><body><table border="1"><tr>${h}</tr>${b}</table></body></html>`;
}

export function modal(html, { wide = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal ${wide ? 'wide' : ''}"><button class="modal-x" aria-label="Close">×</button>${html}</div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.addEventListener('click', e => { if (e.target === wrap || e.target.classList.contains('modal-x')) close(); });
  return { el: wrap.querySelector('.modal'), close };
}

export function registerSW() {
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
