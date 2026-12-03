// Canvas renderer — flat, Mini Metro-ish: paper background, thick octilinear runs.
import { TERRAIN, HZ, MEDIA, PALETTE, TOWER_GEN, BLOCK } from './config.js';
import { inRect, idx } from './world.js';
import { nodeById, linkMbps } from './network.js';

const ERA_BG = [
  [1984, '#f3eee2'], [1995, '#f4f1e8'], [2005, '#f5f4ef'], [2015, '#f6f6f3'],
];

export class Renderer {
  constructor(canvas) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.cam = { cx: 30, cy: 20, z: 24 };
    this.target = { cx: 30, cy: 20, z: 24 };
    this.manual = false;
    this.dpr = 1;
    this.resize();
  }
  resize() {
    const r = this.c.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.c.width = Math.max(1, Math.round(r.width * this.dpr));
    this.c.height = Math.max(1, Math.round(r.height * this.dpr));
    this.W = r.width;
    this.H = r.height;
  }
  fit(s) {
    const r = s.reveal;
    const w = r.x1 - r.x0 + 1, h = r.y1 - r.y0 + 1;
    this.target.cx = r.x0 + w / 2;
    this.target.cy = r.y0 + h / 2;
    this.target.z = Math.min(this.W / (w + 1.5), this.H / (h + 1.5));
  }
  toScreen(x, y) {
    const { cx, cy, z } = this.cam;
    return [(x - cx) * z + this.W / 2, (y - cy) * z + this.H / 2];
  }
  /** tile centre on screen */
  tc(x, y) { return this.toScreen(x + 0.5, y + 0.5); }
  toTile(px, py) {
    const { cx, cy, z } = this.cam;
    return [Math.floor((px - this.W / 2) / z + cx), Math.floor((py - this.H / 2) / z + cy)];
  }

  draw(s, ui, now) {
    if (!this.manual) this.fit(s);
    const k = 0.12;
    this.cam.cx += (this.target.cx - this.cam.cx) * k;
    this.cam.cy += (this.target.cy - this.cam.cy) * k;
    this.cam.z += (this.target.z - this.cam.z) * k;
    const g = this.g;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const year = 1984 + s.month / 12;
    let bg = ERA_BG[0][1];
    for (const [y, c] of ERA_BG) if (year >= y) bg = c;
    g.fillStyle = '#ddd7c9';
    g.fillRect(0, 0, this.W, this.H);
    this.terrain(s, bg);
    if (ui.overlay === 'hazard' || ui.tool !== 'select') this.hazards(s, ui.overlay === 'hazard' ? 1 : 0.35);
    this.riverAndFault(s);
    if (ui.overlay === 'cable') this.cableOverlay(s);
    if (ui.overlay === 'coverage' || ui.tool !== 'select') this.coverage(s, ui);
    this.decree(s, now);
    this.warnings(s, now);
    this.links(s, ui, now);
    this.buildings(s, ui, now);
    this.nodes(s, ui, now);
    this.effects(s, ui, now);
    this.preview(s, ui);
    this.selection(s, ui, now);
  }

  terrain(s, bg) {
    const g = this.g, z = this.cam.z, m = s.map;
    const r = s.reveal;
    for (let y = 0; y < m.h; y++) {
      for (let x = 0; x < m.w; x++) {
        const t = m.terrain[idx(x, y)];
        const shown = inRect(r, x, y);
        const [px, py] = this.toScreen(x, y);
        if (px > this.W || py > this.H || px + z < 0 || py + z < 0) continue;
        let col;
        if (t === TERRAIN.OCEAN) col = shown ? '#cfe2e6' : '#c6d3d2';
        else if (t === TERRAIN.HILLS) col = shown ? '#e7e2cc' : '#d3ccb9';
        else col = shown ? bg : '#ddd7c9';
        g.fillStyle = col;
        g.fillRect(px, py, z + 0.6, z + 0.6);
        if (t === TERRAIN.HILLS && shown && z > 10) {
          g.strokeStyle = 'rgba(140,130,95,0.35)';
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(px + z * 0.25, py + z * 0.7);
          g.lineTo(px + z * 0.45, py + z * 0.35);
          g.lineTo(px + z * 0.65, py + z * 0.7);
          g.stroke();
        }
      }
    }
    // franchise boundary
    const [ax, ay] = this.toScreen(r.x0, r.y0), [bx, by] = this.toScreen(r.x1 + 1, r.y1 + 1);
    g.strokeStyle = 'rgba(36,48,63,0.35)';
    g.setLineDash([6, 6]);
    g.lineWidth = 1.5;
    g.strokeRect(ax, ay, bx - ax, by - ay);
    g.setLineDash([]);
  }

  hazards(s, alpha) {
    const g = this.g, z = this.cam.z, m = s.map;
    for (let y = s.reveal.y0; y <= s.reveal.y1; y++)
      for (let x = s.reveal.x0; x <= s.reveal.x1; x++) {
        const h = m.hazard[idx(x, y)];
        if (!h) continue;
        const [px, py] = this.toScreen(x, y);
        if (h & HZ.FIRE) { g.fillStyle = `rgba(230,120,40,${0.13 * alpha})`; g.fillRect(px, py, z, z); }
        if (h & HZ.FLOOD) { g.fillStyle = `rgba(60,130,200,${0.14 * alpha})`; g.fillRect(px, py, z, z); }
        if (h & HZ.FAULT) { g.fillStyle = `rgba(200,40,40,${0.1 * alpha})`; g.fillRect(px, py, z, z); }
      }
  }

  riverAndFault(s) {
    const g = this.g, z = this.cam.z, m = s.map;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.strokeStyle = '#a9cfe0';
    g.lineWidth = Math.max(2, z * 0.28);
    g.beginPath();
    m.river.forEach(([x, y], i) => { const [px, py] = this.tc(x, y); i ? g.lineTo(px, py) : g.moveTo(px, py); });
    g.stroke();
    const [a, b] = m.fault;
    const [ax, ay] = this.tc(a[0], a[1]), [bx, by] = this.tc(b[0], b[1]);
    g.strokeStyle = 'rgba(190,50,50,0.45)';
    g.lineWidth = 1.5;
    g.setLineDash([z * 0.4, z * 0.25]);
    g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
    g.setLineDash([]);
  }

  cableOverlay(s) {
    const g = this.g, z = this.cam.z;
    for (const b of s.buildings) {
      if (s.month < b.cableAt) continue;
      const [px, py] = this.toScreen(b.x, b.y);
      g.fillStyle = s.month >= 180 ? 'rgba(210,60,120,0.22)' : 'rgba(210,60,120,0.12)';
      g.fillRect(px, py, z, z);
    }
  }

  coverage(s, ui) {
    const g = this.g, z = this.cam.z;
    for (const n of s.nodes) {
      const h = BLOCK[n.type];
      if (h == null) continue;
      const [px, py] = this.toScreen(n.x - h, n.y - h);
      const w = (h * 2 + 1) * z;
      const col = n.type === 'co' ? '36,48,63' : n.type === 'cab' ? '53,106,214' : '192,119,58';
      g.fillStyle = `rgba(${col},${n.type === 'co' ? 0.05 : 0.06})`;
      g.fillRect(px, py, w, w);
      g.strokeStyle = `rgba(${col},0.45)`;
      g.setLineDash(n.type === 'co' ? [] : [4, 4]);
      g.lineWidth = 1;
      g.strokeRect(px + 0.5, py + 0.5, w - 1, w - 1);
      g.setLineDash([]);
    }
  }

  decree(s, now) {
    const d = s.reg.decree;
    if (!d) return;
    const g = this.g;
    const [ax, ay] = this.toScreen(d.rect.x0, d.rect.y0), [bx, by] = this.toScreen(d.rect.x1 + 1, d.rect.y1 + 1);
    g.strokeStyle = '#c9971c';
    g.lineWidth = 2;
    g.setLineDash([10, 5]);
    g.lineDashOffset = -now / 60;
    g.strokeRect(ax, ay, bx - ax, by - ay);
    g.setLineDash([]);
    g.lineDashOffset = 0;
    this.label(`Consent decree area — ${Math.round((d.spent / d.amount) * 100)}% invested`, ax + 4, ay - 6, '#8a6a12', 'left');
  }

  warnings(s, now) {
    const g = this.g, z = this.cam.z;
    const pulse = 0.5 + 0.5 * Math.sin(now / 250);
    for (const w of s.warnings) {
      const col = w.type === 'fire' ? '230,70,30' : w.type === 'flood' ? '40,110,220' : '230,180,20';
      g.fillStyle = `rgba(${col},${0.15 + 0.2 * pulse})`;
      for (const [x, y] of w.tiles) { const [px, py] = this.toScreen(x, y); g.fillRect(px, py, z, z); }
      const r = w.rect;
      if (w.tiles.length) {
        const [px, py] = this.toScreen((r.x0 + r.x1 + 1) / 2, r.y0);
        this.label(w.type === 'fire' ? '⚠ RED FLAG WARNING' : w.type === 'flood' ? '⚠ STORM WARNING' : '⚠ PSPS SHUTOFF', px, py - 4, `rgb(${col})`);
      }
    }
  }

  links(s, ui, now) {
    const g = this.g, z = this.cam.z;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const l of s.links) {
      const pts = l.path.map(([x, y]) => this.tc(x, y));
      let w = l.kind === 'feeder' ? Math.max(2, z * 0.13) : Math.max(3, z * 0.2);
      if (l.media === 'fiber') w *= 1.1;
      let col = MEDIA[l.media].color;
      if (ui.overlay === 'load') col = utilColor(l._util || 0);
      if (l.buried) {
        g.strokeStyle = 'rgba(36,48,63,0.5)';
        g.lineWidth = w + 3;
        this.poly(pts);
      }
      g.strokeStyle = col;
      g.lineWidth = w;
      if (l.kind === 'transit' || l.kind === 'backhaul') g.setLineDash([w * 2, w * 0.9]);
      this.poly(pts);
      g.setLineDash([]);
      if (l.coils) {
        // load coils: little ticks every tile
        g.strokeStyle = '#24303f';
        g.lineWidth = 1.5;
        for (let i = 1; i < pts.length; i++) {
          const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
          const len = Math.hypot(x1 - x0, y1 - y0), n = Math.max(1, Math.floor(len / z));
          const nx = -(y1 - y0) / len, ny = (x1 - x0) / len;
          for (let j = 0; j < n; j++) {
            const t = (j + 0.5) / n, cx = x0 + (x1 - x0) * t, cy = y0 + (y1 - y0) * t;
            g.beginPath(); g.moveTo(cx - nx * w, cy - ny * w); g.lineTo(cx + nx * w, cy + ny * w); g.stroke();
          }
        }
      }
      if (l.cut > 0 && Math.floor(now / 300) % 2) {
        const [mx, my] = midpoint(pts);
        this.cross(mx, my, Math.max(6, z * 0.3), '#d8453b');
      }
      if ((ui.overlay === 'load' || ui.sel?.id === l.id) && l.kind !== 'feeder' && z > 14) {
        const [mx, my] = midpoint(pts);
        this.label(`${Math.round((l._util || 0) * 100)}%`, mx, my - w, utilColor(l._util || 0));
      }
    }
  }

  buildings(s, ui, now) {
    const g = this.g, z = this.cam.z;
    const pulse = 0.5 + 0.5 * Math.sin(now / 200);
    for (const b of s.buildings) {
      const [cx, cy] = this.tc(b.x, b.y);
      if (cx < -z || cy < -z || cx > this.W + z || cy > this.H + z) continue;
      const svc = b.svc;
      let fill = PALETTE.tech.none, stroke = null;
      if (svc && svc.served > 0) fill = PALETTE.tech[svc.tech] || PALETTE.tech.copper;
      if (svc && svc.held > 0) { stroke = PALETTE.tech.held; if (!svc.served) fill = '#fff'; }
      if (ui.overlay === 'sat') fill = satColor(b.sat);
      g.globalAlpha = svc?.served > 0 ? 0.45 + 0.55 * Math.max(b.vShare, b.bShare) : 0.9;
      g.fillStyle = fill;
      const f = 0.6 + 0.4 * Math.min(1, b.units / b.full);
      shape(g, b.type, cx, cy, z * f, fill, stroke);
      g.globalAlpha = 1;
      if (b.bbs) this.label('BBS', cx, cy - z * 0.45, '#8a59b8');
      if (b.complaints > 0.4) {
        g.fillStyle = `rgba(216,69,59,${0.5 + 0.5 * pulse})`;
        g.beginPath();
        g.arc(cx + z * 0.3, cy - z * 0.3, Math.max(2.5, z * 0.11), 0, Math.PI * 2);
        g.fill();
      }
    }
  }

  nodes(s, ui, now) {
    const g = this.g, z = this.cam.z;
    const blink = Math.floor(now / 350) % 2;
    for (const n of s.nodes) {
      const [cx, cy] = this.tc(n.x, n.y);
      const down = (n.down || 0) > 0 || (n.pspsDays || 0) > 0;
      g.lineWidth = Math.max(2, z * 0.1);
      const ink = down && blink ? '#d8453b' : '#24303f';
      g.strokeStyle = ink;
      if (n.type === 'co') {
        const r = z * 0.46;
        g.fillStyle = '#fff';
        roundRect(g, cx - r, cy - r, r * 2, r * 2, r * 0.3);
        g.fill(); g.stroke();
        if (n.fttp) this.ring(cx, cy, r * 1.35, MEDIA.fiber.color, n.fttp.progress);
        g.fillStyle = ink;
        g.font = `700 ${Math.max(8, z * 0.34)}px system-ui, sans-serif`;
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(n.sw === 'analog' ? 'X' : n.sw === 'digital' ? 'D' : 'IP', cx, cy + 0.5);
        this.label(n.name, cx, cy - r - 5, '#24303f');
      } else if (n.type === 'cab') {
        const r = z * 0.24;
        g.fillStyle = n.dsl === 'vdsl' ? MEDIA.t1.color : n.dsl === 'adsl' ? PALETTE.tech.dsl : '#fff';
        g.fillRect(cx - r, cy - r, r * 2, r * 2);
        g.strokeRect(cx - r, cy - r, r * 2, r * 2);
        if (n.fttp) this.ring(cx, cy, r * 1.8, MEDIA.fiber.color, n.fttp.progress);
      } else if (n.type === 'ext') {
        g.fillStyle = '#fff';
        g.beginPath(); g.arc(cx, cy, z * 0.17, 0, Math.PI * 2); g.fill(); g.stroke();
      } else if (n.type === 'hub') {
        g.fillStyle = n.meetme ? '#24303f' : '#fff';
        g.beginPath(); g.arc(cx, cy, z * 0.5, 0, Math.PI * 2); g.fill(); g.stroke();
        g.beginPath(); g.arc(cx, cy, z * 0.3, 0, Math.PI * 2); g.strokeStyle = n.meetme ? '#fff' : ink; g.stroke();
        // the long-distance line off toward the national network
        g.strokeStyle = n.uplink === 'fiber' ? MEDIA.fiber.color : MEDIA[n.uplink].color;
        g.lineWidth = Math.max(3, z * 0.22);
        g.setLineDash([z * 0.3, z * 0.2]);
        g.beginPath(); g.moveTo(cx + z * 0.5, cy); g.lineTo(this.W + 20, cy - z * 1.5); g.stroke();
        g.setLineDash([]);
        this.label(n.meetme ? 'Meet-Me Room' : 'Toll Point', cx, cy - z * 0.6 - 4, '#24303f');
        this.label('→ National Telco', cx + z * 1.6, cy - z * 0.55, '#6b7280', 'left');
      } else if (n.type === 'tower') {
        const r = z * 0.32;
        const connected = s.links.some((l) => l.a === n.id || l.b === n.id);
        g.fillStyle = n.lost ? '#bbb' : ['#999', '#9aa', '#7aa', '#4a9', '#2a8', '#085'][n.gen] || '#555';
        g.beginPath(); g.moveTo(cx, cy - r); g.lineTo(cx + r, cy + r * 0.8); g.lineTo(cx - r, cy + r * 0.8); g.closePath();
        g.fill();
        g.strokeStyle = '#24303f';
        if (!connected && !n.lost) g.setLineDash([3, 2]);
        g.stroke(); g.setLineDash([]);
        if (z > 14) this.label(TOWER_GEN[n.gen].name.split(' ')[0], cx, cy + r + 9, '#4b5563');
        if (!connected && !n.lost) this.label('$', cx + r, cy - r, '#12a88c');
      } else if (n.type === 'isp') {
        const r = z * 0.28;
        g.fillStyle = n.alive ? '#fde68a' : '#ddd';
        g.beginPath();
        for (let i = 0; i < 6; i++) { const a = (Math.PI / 3) * i; g.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
        g.closePath(); g.fill(); g.stroke();
        if (z > 14 && n.alive) this.label(n.name, cx, cy + r + 9, '#4b5563');
      }
    }
  }

  effects(s, ui, now) {
    const g = this.g, z = this.cam.z;
    for (const e of s.effects) {
      if (s.month - e.m > 1) continue;
      ui.fxStart[e.m + e.type] ??= now;
      const t = (now - ui.fxStart[e.m + e.type]) / 1000;
      if (e.type === 'quake' && t < 3) {
        const [cx, cy] = this.tc(e.x, e.y);
        for (let i = 0; i < 3; i++) {
          const rr = ((t + i * 0.4) % 1.2) / 1.2;
          g.strokeStyle = `rgba(200,40,40,${1 - rr})`;
          g.lineWidth = 3;
          g.beginPath(); g.arc(cx, cy, rr * e.r * z, 0, Math.PI * 2); g.stroke();
        }
      }
      if (e.type === 'fire') {
        for (const k of e.tiles) {
          const [x, y] = k.split(',').map(Number);
          const [px, py] = this.toScreen(x, y);
          g.fillStyle = `rgba(${t < 4 ? '240,90,20' : '90,80,70'},${t < 4 ? 0.45 + 0.2 * Math.sin(now / 90 + x) : 0.25})`;
          g.fillRect(px, py, z, z);
        }
      }
      if (e.type === 'flood') {
        for (const [x, y] of e.tiles) {
          const [px, py] = this.toScreen(x, y);
          g.fillStyle = 'rgba(40,110,220,0.3)';
          g.fillRect(px, py, z, z);
        }
      }
    }
    if (s.powerEvent && s.powerEvent.kind === 'psps') {
      const r = s.powerEvent;
      const [ax, ay] = this.toScreen(r.x0, r.y0), [bx, by] = this.toScreen(r.x1 + 1, r.y1 + 1);
      g.fillStyle = 'rgba(20,20,40,0.15)';
      g.fillRect(ax, ay, bx - ax, by - ay);
    }
  }

  preview(s, ui) {
    const g = this.g, z = this.cam.z;
    const p = ui.preview;
    if (!p) return;
    if (p.block != null && p.x != null) {
      const [px, py] = this.toScreen(p.x - p.block, p.y - p.block);
      const w = (p.block * 2 + 1) * z;
      g.fillStyle = p.ok ? 'rgba(18,168,140,0.12)' : 'rgba(216,69,59,0.12)';
      g.fillRect(px, py, w, w);
      g.strokeStyle = p.ok ? '#12a88c' : '#d8453b';
      g.lineWidth = 2;
      g.strokeRect(px, py, w, w);
    }
    if (p.path) {
      g.strokeStyle = p.ok ? (p.media === 'fiber' ? MEDIA.fiber.color : MEDIA.copper.color) : '#d8453b';
      g.globalAlpha = 0.75;
      g.lineWidth = Math.max(3, z * 0.18);
      g.setLineDash([z * 0.3, z * 0.15]);
      this.poly(p.path.map(([x, y]) => this.tc(x, y)));
      g.setLineDash([]);
      g.globalAlpha = 1;
    }
    if (p.x != null && p.type) {
      const [cx, cy] = this.tc(p.x, p.y);
      g.globalAlpha = 0.7;
      g.strokeStyle = '#24303f';
      g.fillStyle = '#fff';
      g.lineWidth = 2;
      const r = p.type === 'co' ? z * 0.46 : p.type === 'cab' ? z * 0.24 : z * 0.17;
      if (p.type === 'ext') { g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill(); g.stroke(); }
      else { g.fillRect(cx - r, cy - r, r * 2, r * 2); g.strokeRect(cx - r, cy - r, r * 2, r * 2); }
      g.globalAlpha = 1;
    }
  }

  selection(s, ui, now) {
    const g = this.g, z = this.cam.z;
    const sel = ui.sel;
    if (sel?.kind === 'node') {
      const n = nodeById(s, sel.id);
      if (!n) return;
      const [cx, cy] = this.tc(n.x, n.y);
      g.strokeStyle = '#12a88c';
      g.lineWidth = 2;
      g.setLineDash([5, 4]);
      g.lineDashOffset = -now / 40;
      g.beginPath(); g.arc(cx, cy, z * 0.75, 0, Math.PI * 2); g.stroke();
      g.setLineDash([]);
      g.lineDashOffset = 0;
      const h = BLOCK[n.type];
      if (h != null) {
        const [px, py] = this.toScreen(n.x - h, n.y - h);
        g.strokeStyle = 'rgba(18,168,140,0.8)';
        g.strokeRect(px, py, (h * 2 + 1) * z, (h * 2 + 1) * z);
      }
    }
    if (sel?.kind === 'link') {
      const l = s._.linkById.get(sel.id);
      if (!l) return;
      g.strokeStyle = 'rgba(18,168,140,0.45)';
      g.lineWidth = Math.max(8, z * 0.45);
      this.poly(l.path.map(([x, y]) => this.tc(x, y)));
    }
    if (sel?.kind === 'building') {
      const b = s._.bById.get(sel.id);
      if (!b) return;
      const [px, py] = this.toScreen(b.x, b.y);
      g.strokeStyle = '#12a88c';
      g.lineWidth = 2;
      g.strokeRect(px + 1, py + 1, z - 2, z - 2);
    }
    if (ui.hover && ui.tool === 'select' && !sel) {
      const [px, py] = this.toScreen(ui.hover[0], ui.hover[1]);
      g.strokeStyle = 'rgba(36,48,63,0.25)';
      g.lineWidth = 1;
      g.strokeRect(px + 0.5, py + 0.5, z - 1, z - 1);
    }
  }

  // ---- primitives
  poly(pts) {
    const g = this.g;
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  }
  ring(cx, cy, r, col, frac) {
    const g = this.g;
    g.strokeStyle = 'rgba(18,168,140,0.25)';
    g.lineWidth = 3;
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
    g.strokeStyle = col;
    g.beginPath(); g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac); g.stroke();
    g.strokeStyle = '#24303f';
  }
  cross(x, y, r, col) {
    const g = this.g;
    g.strokeStyle = col;
    g.lineWidth = 3;
    g.beginPath(); g.moveTo(x - r, y - r); g.lineTo(x + r, y + r); g.moveTo(x + r, y - r); g.lineTo(x - r, y + r); g.stroke();
  }
  label(t, x, y, col = '#24303f', align = 'center') {
    const g = this.g;
    g.font = '600 11px system-ui, sans-serif';
    g.textAlign = align;
    g.textBaseline = 'alphabetic';
    g.lineWidth = 3;
    g.strokeStyle = 'rgba(246,243,236,0.9)';
    g.strokeText(t, x, y);
    g.fillStyle = col;
    g.fillText(t, x, y);
  }
}

function shape(g, type, cx, cy, z, fill, stroke) {
  g.beginPath();
  if (type === 'house') g.rect(cx - z * 0.2, cy - z * 0.2, z * 0.4, z * 0.4);
  else if (type === 'town') { g.rect(cx - z * 0.3, cy - z * 0.12, z * 0.26, z * 0.3); g.rect(cx + z * 0.04, cy - z * 0.18, z * 0.26, z * 0.36); }
  else if (type === 'apt') g.rect(cx - z * 0.2, cy - z * 0.36, z * 0.4, z * 0.72);
  else if (type === 'biz') { g.moveTo(cx, cy - z * 0.34); g.lineTo(cx + z * 0.34, cy); g.lineTo(cx, cy + z * 0.34); g.lineTo(cx - z * 0.34, cy); g.closePath(); }
  else g.arc(cx, cy, z * 0.13, 0, Math.PI * 2);
  g.fill();
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = 2; g.stroke(); }
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
function midpoint(pts) {
  if (pts.length === 2) return [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2];
  return pts[1];
}
export function utilColor(u) {
  if (u < 0.5) return '#12a88c';
  if (u < 0.75) return '#9ab83a';
  if (u < 0.9) return '#e0a02c';
  return '#d8453b';
}
export function satColor(v) {
  const t = Math.max(0, Math.min(1, (v - 40) / 50));
  const r = Math.round(216 + (18 - 216) * t), gg = Math.round(69 + (168 - 69) * t), b = Math.round(59 + (140 - 59) * t);
  return `rgb(${r},${gg},${b})`;
}
export { linkMbps };
