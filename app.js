/* =========================================================
   Cesim 决策看板 / 尖烽时刻结果可视化
   纯前端 · 离线可用 · 数据不外传
   ========================================================= */
(function () {
  'use strict';

  /* ---------------- 常量 ---------------- */
  const TEAM_SET = new Set(['Green', 'Red', 'Blue', 'Orange', 'Grey', 'Gray', 'Ochre', 'Pink', 'Navy',
    'Yellow', 'Olive', 'Brown', 'Black', 'Purple', 'White', 'Cyan', 'Magenta', 'Silver', 'Gold', 'Teal']);

  const COLORS = {
    Green: '#34d399', Red: '#f87171', Blue: '#60a5fa', Orange: '#fb923c', Grey: '#9ca3af', Gray: '#9ca3af',
    Ochre: '#d9a531', Pink: '#f472b6', Navy: '#5b8def', Yellow: '#facc15', Olive: '#a3b34a',
    Brown: '#b98a5e', Black: '#8b93a1', Purple: '#a78bfa', White: '#e5e7eb', Cyan: '#22d3ee',
    Magenta: '#e879f9', Silver: '#c0c7d1', Gold: '#eab308', Teal: '#2dd4bf'
  };
  const FALLBACK = ['#22d3ee', '#f472b6', '#a3e635', '#fb923c', '#818cf8', '#2dd4bf', '#facc15', '#94a3b8'];
  const colorOf = (t, i) => COLORS[t] || FALLBACK[(i || 0) % FALLBACK.length];

  const AXT = { color: '#8ea2bb', fontSize: 11 };
  const AXISLINE = { lineStyle: { color: '#2c3d52' } };
  const SPLIT = { lineStyle: { color: '#1b2634' } };

  /* ---------------- 状态 ---------------- */
  const S = {
    snapMode: 'diff',
    sets: [],        // [{round, me, teams:[], metrics:[{group,section,label,values}]}]
    active: 0,
    view: 'overview',
    metricKey: '',
    picked: new Set(),   // 参与雷达/趋势的组
    tableGroup: ''
  };

  /* ---------------- 工具 ---------------- */
  const $ = (s) => document.querySelector(s);
  const clean = (s) => (s == null ? '' : String(s)).replace(/\u00a0/g, ' ').replace(/\u2212/g, '-').replace(/\s+/g, ' ').trim();

  function toNum(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (v == null) return null;
    let s = String(v).trim().replace(/\u00a0/g, '').replace(/\u2212/g, '-').replace(/\s/g, '');
    if (s === '' || s === '-' || s === '--' || /^n\/?a$/i.test(s) || s === 'null') return null;
    if (s.endsWith('%')) s = s.slice(0, -1);
    s = s.replace(/,/g, '');
    if (!/^-?\d*\.?\d+$/.test(s)) return null;
    const n = parseFloat(s);
    return isFinite(n) ? n : null;
  }

  function fmt(v, digits) {
    if (v == null || !isFinite(v)) return '—';
    const d = digits == null ? (Math.abs(v) >= 100 ? 0 : 2) : digits;
    return v.toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtShort(v) {
    if (v == null || !isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (a >= 1e4) return (v / 1e3).toFixed(1) + 'k';
    return fmt(v, a >= 100 ? 0 : (a >= 10 ? 1 : 2));
  }
  const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
  function std(a) {
    if (a.length < 2) return 0;
    const m = mean(a);
    return Math.sqrt(a.reduce((s, v) => s + (v - m) * (v - m), 0) / (a.length - 1));
  }
  const sum = (a) => a.reduce((x, y) => x + (isFinite(y) ? y : 0), 0);

  function download(name, content, type) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: type || 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  /* ---------------- 小组别名（同一支队在不同回合可能有不同叫法） ---------------- */
  const ALIAS_KEY = 'cesim-viz-alias-v1';
  let ALIASES = {};

  function loadAliases() {
    try {
      const raw = localStorage.getItem(ALIAS_KEY);
      if (raw) { ALIASES = JSON.parse(raw) || {}; return; }
    } catch (e) { /* ignore */ }
    ALIASES = Object.assign({}, window.__CESIM_ALIASES__ || {});
    saveAliases();
  }
  function saveAliases() {
    try { localStorage.setItem(ALIAS_KEY, JSON.stringify(ALIASES)); } catch (e) { /* ignore */ }
  }
  function aliasOf(t) {
    const s = clean(t);
    if (!s) return '';
    const a = ALIASES[s];
    return a && a !== s ? a : s;
  }
  function setAlias(from, to) {
    from = clean(from); to = clean(to);
    if (!from) return;
    if (!to || to === from) delete ALIASES[from];
    else ALIASES[from] = to;
    saveAliases();
    S.sets.forEach(recanon);
    S.picked = new Set([...S.picked].map(aliasOf));
    S.metricKey = '';
    boot();
  }
  /** 把一批数据里的队名统一成别名后的名字（幂等） */
  function recanon(ds) {
    if (!ds) return ds;
    ds.teams = ds.teams.map(aliasOf).filter((t, i, a) => t && a.indexOf(t) === i);
    ds.metrics.forEach((m) => {
      const nv = {};
      Object.keys(m.values).forEach((k) => {
        const c = aliasOf(k);
        if (nv[c] == null) nv[c] = m.values[k];
      });
      m.values = nv;
    });
    ds.me = aliasOf(ds.me || '');
    return ds;
  }

  /* ---------------- 数据集构建 ---------------- */
  function makeDataset(round, me, teams, metrics, source) {
    // 去重：同 group|section|label 合并数值
    const map = new Map();
    metrics.forEach((m) => {
      if (!m || m.values == null) return;
      const key = [m.group, m.section, m.label].join('\u0001');
      let cur = map.get(key);
      if (!cur) { cur = { group: m.group || '', section: m.section || '', label: m.label, values: {} }; map.set(key, cur); }
      Object.keys(m.values).forEach((t) => {
        const v = toNum(m.values[t]);
        const c = aliasOf(t);
        if (v != null && c) cur.values[c] = v;
      });
    });
    const list = [...map.values()].filter((m) => Object.keys(m.values).length > 0);
    const teamOrder = [];
    (teams || []).forEach((t) => { const c = aliasOf(t); if (c && !teamOrder.includes(c)) teamOrder.push(c); });
    list.forEach((m) => Object.keys(m.values).forEach((t) => { if (!teamOrder.includes(t)) teamOrder.push(t); }));
    return { round: round || '未命名回合', me: aliasOf(me || ''), teams: teamOrder, metrics: list, source: source || '' };
  }

  /* ---------------- 解析：Cesim 结果页 HTML ---------------- */
  function parseCesimHtml(text, fileName) {
    const doc = new DOMParser().parseFromString(text, 'text/html');
    const body = clean(doc.body ? doc.body.textContent : '');

    // 注意：页面上“练习回合2: 09:10:02”是倒计时，不是回合名，要排除
    let round = (body.match(/(练习回合\s*\d+|初始回合\s*\d+|第\s*\d+\s*回合)(?!\s*[:：]\s*\d)/) || [])[1] || '';
    let me = (body.match(/小组:\s*([A-Z][a-z]+)/) || [])[1] || '';
    let course = (body.match(/课程:\s*(.{0,40}?)\s*市场/) || [])[1] || '';
    if (!round) round = (fileName || '').replace(/\.[^.]+$/, '');

    const metrics = [];
    const teams = [];
    const cls = (el) => (el.className && el.className.baseVal != null ? el.className.baseVal : el.className) || '';
    const hasC = (el, k) => cls(el).indexOf(k) >= 0;

    doc.querySelectorAll('table').forEach((table) => {
      // --- 排序页（ranking）---
      const isRank = !!table.querySelector('tr > td[class*="ranking__"]');
      if (isRank) {
        const trs = [...table.querySelectorAll('tr')];
        trs.slice(1).forEach((tr) => {
          const cells = [...tr.children].map((c) => clean(c.textContent));
          if (!cells[0] || toNum(cells[0]) != null) return;
          const team = cells[0];
          if (!teams.includes(team)) teams.push(team);
        });
        const header = trs.length ? [...trs[0].children].map((c) => clean(c.textContent)) : [];
        trs.slice(1).forEach((tr) => {
          const cells = [...tr.children].map((c) => clean(c.textContent));
          if (!cells[0] || toNum(cells[0]) != null) return;
          for (let i = 1; i < header.length; i++) {
            const v = toNum(cells[i]);
            if (v == null) continue;
            metrics.push({ group: '排序', section: '', label: header[i] || ('列' + i), values: { [cells[0]]: v } });
          }
        });
        return;
      }

      let title = '', section = '', teamCols = null;
      [...table.querySelectorAll('tr')].forEach((tr) => {
        const cells = [...tr.children];
        if (!cells.length) return;
        const texts = cells.map((c) => clean(c.textContent));
        const nonEmpty = texts.filter((x) => x !== '').length;
        if (!nonEmpty) return;

        if (cells.some((c) => hasC(c, 'chart-container'))) return;

        if (!title) {
          const t = cells.find((c) => hasC(c, '__title') && !hasC(c, 'col-title') && !hasC(c, 'row-title'));
          if (t && clean(t.textContent)) { title = clean(t.textContent); return; }
        }
        const hd = cells.find((c) => hasC(c, '__heading'));
        if (hd && clean(hd.textContent)) { section = clean(hd.textContent); return; }

        const colTs = cells.filter((c, i) => hasC(c, 'col-title') && texts[i] && toNum(texts[i]) == null);
        if (colTs.length >= 2) {
          teamCols = cells.map((c, i) => ({ team: texts[i], i })).filter((o) => o.team && toNum(o.team) == null);
          teamCols.forEach((o) => { if (!teams.includes(o.team)) teams.push(o.team); });
          return;
        }
        if (!teamCols) return;

        // 数据行
        const vals = [];
        const labels = [];
        cells.forEach((c, i) => {
          if (hasC(c, 'row-title')) { if (texts[i]) labels.push(texts[i]); }
          else if (hasC(c, 'value') || hasC(c, 'number')) vals.push(toNum(texts[i]));
        });
        if (!vals.length) {
          const tail = texts.slice(texts.length - teamCols.length);
          const nums = tail.map(toNum);
          if (nums.some((x) => x != null)) {
            vals.push(...nums);
            labels.push(...texts.slice(0, texts.length - teamCols.length));
          }
        }
        if (vals.length !== teamCols.length) return;
        const label = labels.filter((x) => x !== '').join(' / ') || texts[0];
        if (!label) return;
        const values = {};
        teamCols.forEach((o, k) => { if (vals[k] != null) values[o.team] = vals[k]; });
        metrics.push({ group: title || fileName || '结果', section: section, label: label, values: values });
      });
    });

    if (!metrics.length) return null;
    return makeDataset(round, me, teams, metrics, (course ? course + ' · ' : '') + (fileName || 'HTML'));
  }

  /* ---------------- 解析：Excel ---------------- */
  /* ---------------- 解析：Excel（通用，不依赖队名是颜色） ---------------- */
  const BLOCK_HINT = /(概要|市场报告|生产报告|物流报告|损益表|资产负债表|现金流量表|关键财务指标|价值创造|市场份额)/;
  const isBlank = (v) => v === '' || v == null;

  function workbookToDataset(wb, fileName) {
    const metrics = [];
    const teams = [];

    wb.SheetNames.forEach((sn) => {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: '', blankrows: true });
      if (!rows || !rows.length) return;

      /* --- 1) 找出所有"队伍列头行"：≥3 个文本单元格，且其后 1~3 行在同样列上有数字 --- */
      const heads = [];
      for (let i = 0; i < rows.length; i++) {
        const cells = rows[i] || [];
        const idxs = [];
        cells.forEach((v, j) => {
          if (isBlank(v)) return;
          if (typeof v === 'number') return;
          const s = clean(v);
          if (s && toNum(s) == null) idxs.push(j);
        });
        if (idxs.length < 3) continue;
        let ok = 0;
        for (let k = i + 1; k <= Math.min(i + 3, rows.length - 1); k++) {
          const rr = rows[k] || [];
          const nums = idxs.filter((j) => typeof rr[j] === 'number' || toNum(rr[j]) != null).length;
          if (nums >= Math.max(2, Math.floor(idxs.length * 0.7))) ok++;
        }
        if (ok >= 1) heads.push({ row: i, cols: idxs.map((j) => ({ team: clean(cells[j]), i: j })) });
      }
      if (!heads.length) return;

      /* --- 2) 逐块解析 --- */
      heads.forEach((h, bi) => {
        const start = h.row + 1;
        const end = (bi + 1 < heads.length) ? heads[bi + 1].row : rows.length;
        const prevHead = bi > 0 ? heads[bi - 1].row : -1;

        // 块标题 = 表头行上方最近的"单单元格文本行"
        let block = '';
        for (let k = h.row - 1; k > prevHead; k--) {
          const ne = (rows[k] || []).filter((v) => !isBlank(v));
          if (!ne.length) continue;
          if (ne.length === 1 && typeof ne[0] === 'string') { block = clean(ne[0]); break; }
          if (ne.some((v) => typeof v === 'number' || toNum(v) != null)) break;
        }
        if (!block) block = sn;

        // 块内标题出现频次：重复出现的＝二级（产品/市场），只出现一次的＝一级（小节）
        const freq = new Map();
        for (let k = start; k < end; k++) {
          const ne = (rows[k] || []).filter((v) => !isBlank(v));
          if (ne.length === 1 && typeof ne[0] === 'string') {
            const t = clean(ne[0]);
            freq.set(t, (freq.get(t) || 0) + 1);
          }
        }

        let lvl1 = '', lvl2 = '', lvl1IsMeasure = false;
        const MEASURE_RE = /(单位|%|欧元|美元|千)/;
        for (let k = start; k < end; k++) {
          const cells = rows[k] || [];
          const ne = cells.filter((v) => !isBlank(v));
          if (!ne.length) continue;

          if (ne.length === 1 && typeof ne[0] === 'string') {
            const t = clean(ne[0]);
            if (!t) continue;
            if (MEASURE_RE.test(t)) {                          // 带单位的＝核算口径层（每单位价格 / 需求,千单位 / 市场份额,%）
              lvl1 = t; lvl2 = ''; lvl1IsMeasure = true;
            } else if (lvl1IsMeasure || (freq.get(t) || 0) >= 2) {
              lvl2 = t;                                        // 产品/地区维度
            } else {
              lvl1 = t; lvl2 = ''; lvl1IsMeasure = false;       // 生产报告里的 芬兰/美国 这类地区
            }
            continue;
          }

          const vals = h.cols.map((c) => toNum(cells[c.i]));
          if (vals.every((v) => v == null)) continue;

          const firstIdx = Math.min.apply(null, h.cols.map((c) => c.i));
          const labels = [];
          for (let j = 0; j < firstIdx; j++) {
            const s = clean(cells[j]);
            if (s !== '' && toNum(s) == null) labels.push(s);
          }
          const label = labels.join(' / ');
          if (!label) continue;

          const values = {};
          h.cols.forEach((c, k2) => { if (vals[k2] != null) values[c.team] = vals[k2]; });
          metrics.push({
            group: block,
            section: [lvl1, lvl2].filter(Boolean).join(' / '),
            label: label,
            values: values
          });
        }
        h.cols.forEach((c) => { if (!teams.includes(c.team)) teams.push(c.team); });
      });
    });

    if (!metrics.length) return null;
    let name = (fileName || '').replace(/\.[^.]+$/, '').replace(/^results?[-_ ]*/i, '');
    return makeDataset(name || fileName, '', teams, metrics, fileName);
  }

  /* ---------------- 读文件 ---------------- */
  async function readFile(file) {
    const name = file.name || 'data';
    const ext = (name.split('.').pop() || '').toLowerCase();
    try {
      if (ext === 'json') {
        const txt = await file.text();
        return fromJson(JSON.parse(txt), name);
      }
      if (ext === 'html' || ext === 'htm') {
        const txt = await file.text();
        const ds = parseCesimHtml(txt, name);
        if (!ds) throw new Error('这个页面里没有可解析的数据表（市场/生产/物流页只有图表占位，请用平台「下载到Excel」）');
        return [ds];
      }
      // excel / csv
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const ds = workbookToDataset(wb, name);
      if (!ds) throw new Error('Excel 里没有识别到团队数据表');
      return [ds];
    } catch (e) {
      console.error(e);
      alert('载入失败：' + name + '\n' + e.message);
      return [];
    }
  }

  function fromJson(obj, name) {
    const out = [];
    const one = (d) => {
      if (!d) return;
      if (Array.isArray(d.teams) && Array.isArray(d.metrics)) {
        out.push(makeDataset((d.meta && d.meta.round) || d.round || name, (d.meta && d.meta.me) || d.me || '',
          d.teams, d.metrics, (d.meta && d.meta.source) || name));
      }
    };
    if (Array.isArray(obj)) obj.forEach(one);
    else if (obj && Array.isArray(obj.rounds)) obj.rounds.forEach(one);
    else one(obj);
    if (!out.length) throw new Error('JSON 里没有 teams / metrics 结构');
    return out;
  }

  /* ---------------- 指标定位 ---------------- */
  function ds() { return S.sets[S.active] || null; }

  function findMetric(d, names) {
    if (!d) return null;
    for (const n of names) {
      const hit = d.metrics.find((m) => ((m.group || '') + ' ' + (m.section || '') + ' ' + m.label).indexOf(n) >= 0
        && Object.keys(m.values).length >= 2);
      if (hit) return hit;
    }
    return null;
  }

  const K = {
    revenue: ['营业收入净额', '净销售额', '销售额', '销售收入'],
    ebit: ['息税前利润（EBIT）', '息税前利润(EBIT)', 'EBIT'],
    ebitPct: ['息税前利润%', '经营利润率'],
    profit: ['本回合利润', '净利润', '利润'],
    cum: ['累计收益', '累计利润'],
    netPct: ['净利润率'],
    gm: ['毛利率'],
    roe: ['ROE', '股东权益回报率'],
    roce: ['ROCE', '已动用资本回报率'],
    cash: ['现金及现金等价物', '净现金'],
    netcash: ['净现金'],
    equity: ['产权比例'],
    current: ['流动比率'],
    cogs: ['销货成本', '可变成本总和'],
    ad: ['广告'],
    care: ['客户关怀'],
    qual: ['质量管理'],
    share: ['市场份额']
  };

  function coreMetric(d) {
    return findMetric(d, K.cum) || findMetric(d, K.revenue) || (d ? d.metrics[0] : null);
  }

  /* ---------------- 图表实例 ---------------- */
  const charts = {};
  function chart(id) {
    const el = document.getElementById(id);
    if (!el) return null;
    if (!charts[id]) {
      charts[id] = echarts.init(el, null, { renderer: 'canvas' });
      window.addEventListener('resize', () => charts[id] && charts[id].resize());
    }
    return charts[id];
  }
  function clearCharts(ids) { ids.forEach((id) => { if (charts[id]) { charts[id].dispose(); delete charts[id]; } }); }

  function noData(id, msg) {
    const c = chart(id);
    if (!c) return;
    c.clear();
    c.setOption({
      title: {
        text: msg || '暂无数据', left: 'center', top: 'middle',
        textStyle: { color: '#6c7f96', fontSize: 13, fontWeight: 400 }
      }
    });
  }

  const baseGrid = { left: 12, right: 24, top: 26, bottom: 12, containLabel: true };

  /* ---------------- 视图：总览 ---------------- */
  function renderOverview() {
    const d = ds();
    if (!d) return empty();
    const teams = d.teams;
    const me = d.me || '';
    const cum = findMetric(d, K.cum) || coreMetric(d);
    const rev = findMetric(d, K.revenue);
    const ebit = findMetric(d, K.ebit);
    const prof = findMetric(d, K.profit);
    const nm = findMetric(d, K.netPct);
    const gm = findMetric(d, K.gm);
    const roe = findMetric(d, K.roe);
    const roce = findMetric(d, K.roce);
    const cash = findMetric(d, K.netcash) || findMetric(d, K.cash);
    const cur = findMetric(d, K.current);
    const eq = findMetric(d, K.equity);

    /* --- KPI --- */
    const rows = teams.map((t) => ({ t: t, v: cum && cum.values[t] != null ? cum.values[t] : null }))
      .filter((x) => x.v != null).sort((a, b) => b.v - a.v);
    const rank = rows.findIndex((x) => x.t === me) + 1;
    const mine = rows.find((x) => x.t === me);
    const lead = rows[0];
    const prev = rank > 1 ? rows[rank - 2] : null;
    const next = rank > 0 && rank < rows.length ? rows[rank] : null;

    const kpi = [];
    kpi.push({
      cls: 'mine', k: '我方 · ' + (me || '未标注') + ' 累计收益',
      v: mine ? fmtShort(mine.v) : '—',
      d: rank ? ('第 ' + rank + ' / ' + rows.length + ' 名') : '—'
    });
    if (lead && mine && lead.t !== me) {
      kpi.push({ k: '与第 1 名差距', v: fmtShort(lead.v - mine.v), d: '领先者 ' + lead.t + ' ' + fmtShort(lead.v) });
    } else if (lead && lead.t === me) {
      kpi.push({ k: '领先优势', v: fmtShort(mine.v - (rows[1] ? rows[1].v : 0)), d: '你目前排第一' });
    }
    if (prev && mine) kpi.push({ k: '距上一名（' + prev.t + '）', v: fmtShort(prev.v - mine.v), d: '追上即进一位' });

    const addAvg = (label, m, digits) => {
      if (!m || m.values[me] == null) return;
      const arr = teams.map((t) => m.values[t]).filter((v) => v != null);
      const avg = mean(arr);
      const diff = m.values[me] - avg;
      kpi.push({
        k: label, v: fmt(m.values[me], digits),
        d: '全体均值 ' + fmt(avg, digits) + ' · <span class="' + (diff >= 0 ? 'up' : 'dn') + '">' + (diff >= 0 ? '+' : '') + fmt(diff, digits) + '</span>'
      });
    };
    addAvg('营业收入净额', rev, 0);
    addAvg('净利润率 %', nm, 2);
    addAvg('经营利润率 %', ebitPctOf(d), 2);
    addAvg('ROE %', roe, 2);
    addAvg('净现金', cash, 0);

    $('#kpis').innerHTML = kpi.map((x) =>
      '<div class="kpi ' + (x.cls || '') + '"><div class="k">' + x.k + '</div><div class="v">' + x.v + '</div><div class="d">' + (x.d || '') + '</div></div>'
    ).join('');

    /* --- 排行条形 --- */
    const c1 = chart('c-rank');
    if (!rows.length) noData('c-rank');
    else {
      const sorted = rows.slice().sort((a, b) => a.v - b.v);
      c1.setOption({
        backgroundColor: 'transparent',
        grid: Object.assign({}, baseGrid, { right: 76, left: 76 }),
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, backgroundColor: '#0e1725', borderColor: '#2c3d52', textStyle: { color: '#e6edf6', fontSize: 12 } },
        xAxis: { type: 'value', axisLabel: Object.assign({ formatter: fmtShort }, AXT), axisLine: AXISLINE, splitLine: SPLIT },
        yAxis: { type: 'category', data: sorted.map((x) => x.t), axisLabel: Object.assign({}, AXT, { color: '#c3d0e0' }), axisLine: AXISLINE, axisTick: { show: false } },
        series: [{
          type: 'bar', barWidth: '62%',
          data: sorted.map((x, i) => ({
            value: x.v,
            itemStyle: {
              color: x.t === me ? '#f5b942' : colorOf(x.t, i),
              opacity: x.t === me ? 1 : 0.72,
              borderRadius: [0, 4, 4, 0],
              borderColor: x.t === me ? '#fff2c4' : 'transparent', borderWidth: x.t === me ? 1 : 0
            }
          })),
          label: {
            show: true, position: 'right', color: '#b9c8da', fontSize: 11.5,
            formatter: (p) => fmtShort(p.value)
          }
        }]
      }, true);
    }

    /* --- 散点 --- */
    const c3 = chart('c-scatter');
    const sx = rev || cum, sy = nm || findMetric(d, K.ebitPct) || findMetric(d, K.gm);
    if (!sx || !sy) noData('c-scatter');
    else {
      const pts = teams.map((t, i) => ({
        name: t, team: t,
        value: [sx.values[t], sy.values[t], cum && cum.values[t] != null ? cum.values[t] : 0],
        itemStyle: { color: colorOf(t, i), opacity: t === me ? 1 : 0.7, borderColor: t === me ? '#fff' : 'transparent', borderWidth: t === me ? 2 : 0 }
      })).filter((p) => p.value[0] != null && p.value[1] != null);
      const absmax = Math.max.apply(null, pts.map((p) => Math.abs(p.value[2])).concat([1]));
      const hot = rows.slice(0, 3).map((x) => x.t).concat([me]);
      c3.setOption({
        backgroundColor: 'transparent',
        grid: Object.assign({}, baseGrid, { left: 60, right: 34, top: 34, bottom: 44 }),
        tooltip: {
          backgroundColor: '#0e1725', borderColor: '#2c3d52', textStyle: { color: '#e6edf6', fontSize: 12 },
          formatter: (p) => '<b>' + p.data.name + '</b><br>' + sx.label + '：' + fmt(p.value[0], 0) +
            '<br>' + sy.label + '：' + fmt(p.value[1], 2) + '<br>' + (cum ? cum.label : '累计') + '：' + fmt(p.value[2], 0)
        },
        xAxis: { type: 'value', name: sx.label, nameTextStyle: AXT, nameLocation: 'middle', nameGap: 26, axisLabel: Object.assign({ formatter: fmtShort }, AXT), axisLine: AXISLINE, splitLine: SPLIT },
        yAxis: { type: 'value', name: sy.label, nameTextStyle: AXT, axisLabel: AXT, axisLine: AXISLINE, splitLine: SPLIT },
        series: [{
          type: 'scatter',
          symbolSize: (v) => 14 + 44 * Math.sqrt(Math.abs(v[2]) / absmax),
          label: {
            show: true, position: 'top', color: '#c3d0e0', fontSize: 11,
            formatter: (p) => (hot.indexOf(p.data.name) >= 0 ? p.data.name : '')
          },
          data: pts,
          markLine: {
            silent: true, symbol: 'none', label: { show: false },
            lineStyle: { color: '#3c4c60', type: 'dashed' },
            data: [{ yAxis: mean(pts.map((p) => p.value[1])) }, { xAxis: mean(pts.map((p) => p.value[0])) }]
          }
        }]
      }, true);
    }

    renderBscCards(d);
  }

  function ebitPctOf(d) { return findMetric(d, K.ebitPct) || findMetric(d, ['息税前利润%', 'EBIT%']); }

  /* --- 热力矩阵 --- */

  /* ---------------- 视图：单指标 ---------------- */


  /* ---------------- 视图：损益结构 ---------------- */
  const COST_ITEMS = ['原材料购买', '生产人员成本', '运输', '库存改变', '广告', '客户关怀', '市场调研',
    '行政管理成本', '解雇成本', '质量管理', '运营改进', '库存持有成本', '厂房', '机器'];

  /** 损益表专属取数：同一标签按产品分行时自动相加（原材料/人工/运输会拆成两行） */
  const PNL_CACHE = new WeakMap();
  function pnlCtx(d) {
    if (!d) return null;
    if (PNL_CACHE.has(d)) return PNL_CACHE.get(d);
    const base = findMetric(d, ['净销售额']) || findMetric(d, ['营业收入净额']);
    if (!base) { PNL_CACHE.set(d, null); return null; }
    const group = base.group;
    const idx = new Map();
    d.metrics.forEach((m) => {
      if (m.group !== group) return;
      const arr = idx.get(m.label) || [];
      arr.push(m);
      idx.set(m.label, arr);
    });
    const ctx = {
      group: group,
      base: base,
      labels: () => [...idx.keys()],
      has: (label) => idx.has(label),
      get(label, team) {
        const arr = idx.get(label);
        if (!arr) return null;
        const vs = arr.map((m) => m.values[team]).filter((v) => v != null);
        return vs.length ? vs.reduce((a, b) => a + b, 0) : null;
      }
    };
    PNL_CACHE.set(d, ctx);
    return ctx;
  }

  function renderPnl() {
    const d = ds();
    if (!d) return empty();
    const teams = d.teams;
    const me = d.me;
    const P = pnlCtx(d);
    // 成本占收入结构（100% 视角）
    const c2 = chart('c-margin');
    const revM = findMetric(d, K.revenue);
    const parts = [
      ['变动成本', '可变成本总和', '#3b82f6'],
      ['营销销售', '营销和销售成本总和', '#22d3ee'],
      ['杂费', '杂费成本总和', '#a78bfa'],
      ['折旧', '__dep', '#fb923c'],
      ['利息', '__int', '#94a3b8']
    ];
    const mkSeries = (fn) => {
      const o = { values: {} };
      teams.forEach((t) => { o.values[t] = fn(t); });
      return o;
    };
    const dep = mkSeries((t) => ((P && P.get('厂房', t)) || 0) + ((P && P.get('机器', t)) || 0));
    const ints = mkSeries((t) => ((P && P.get('长期贷款利息', t)) || 0) + ((P && P.get('短期贷款利息', t)) || 0));
    const resolved = parts.map(([n, key, col]) => {
      if (key === '__dep') return [n, dep, col];
      if (key === '__int') return [n, ints, col];
      const o = mkSeries((t) => (P && P.get(key, t)) || 0);
      const any = teams.some((t) => o.values[t]);
      return any ? [n, o, col] : null;
    }).filter(Boolean);

    const usable = resolved;
    if (!revM || !usable.length) noData('c-margin');
    else {
      const order = teams.slice().sort((a, b) => {
        const ca = usable.reduce((s, p) => s + (p[1].values[a] || 0), 0) / (revM.values[a] || 1);
        const cb = usable.reduce((s, p) => s + (p[1].values[b] || 0), 0) / (revM.values[b] || 1);
        return ca - cb;
      });
      c2.setOption({
        backgroundColor: 'transparent',
        grid: Object.assign({}, baseGrid, { bottom: 96 }),
        tooltip: {
          trigger: 'axis', axisPointer: { type: 'shadow' }, backgroundColor: '#0e1725', borderColor: '#2c3d52',
          textStyle: { color: '#e6edf6', fontSize: 12 },
          valueFormatter: (v) => fmt(v, 1) + '%'
        },
        legend: { bottom: 0, type: 'scroll', data: usable.map((x) => x[0]), textStyle: { color: '#9fb0c6', fontSize: 10.5 }, itemWidth: 9, itemHeight: 7, itemGap: 8 },
        xAxis: { type: 'category', data: order, axisLabel: Object.assign({}, AXT, { rotate: 30, color: '#c3d0e0' }), axisLine: AXISLINE, axisTick: { show: false } },
        yAxis: { type: 'value', max: (v) => Math.ceil(v.max / 20) * 20, axisLabel: Object.assign({ formatter: '{value}%' }, AXT), axisLine: AXISLINE, splitLine: SPLIT },
        series: usable.map(([n, m, col]) => ({
          name: n, type: 'bar', stack: 'cost', barMaxWidth: 30,
          itemStyle: { color: col, opacity: 0.92, borderColor: '#0b0f16', borderWidth: 0.5 },
          data: order.map((t) => {
            const r = revM.values[t];
            if (!r) return 0;
            return +(((m.values[t] || 0) / r) * 100).toFixed(2);
          })
        })).concat([{
          name: '100% 线', type: 'bar', stack: 'cost', data: [], silent: true,
          markLine: {
            silent: true, symbol: 'none',
            lineStyle: { color: '#f5b942', type: 'dashed', width: 1.2 },
            label: { formatter: '收入 100%', color: '#f5b942', fontSize: 11, position: 'insideEndTop' },
            data: [{ yAxis: 100 }]
          }
        }])
      }, true);
    }

    // 瀑布：默认我方，没有就用第一名
    const cum = findMetric(d, K.cum);
    let wf = me || (cum ? teams.slice().sort((a, b) => (cum.values[b] || 0) - (cum.values[a] || 0))[0] : teams[0]);
    $('#wf-team').textContent = wf || '—';
    renderWaterfall(d, wf);
  }

  function val(d, label, team) {
    const P = pnlCtx(d);
    const v = P ? P.get(label, team) : null;
    if (v != null) return v;
    const m = findMetric(d, [label]);
    return m && m.values[team] != null ? m.values[team] : 0;
  }

  function renderWaterfall(d, team) {
    const c = chart('c-waterfall');
    if (!c) return;
    const rev = val(d, '净销售额', team) || val(d, '营业收入净额', team);
    if (!rev) return noData('c-waterfall', '缺少损益表数据');
    const vc = -(val(d, '可变成本总和', team) || val(d, '销货成本', team));
    const mk = -(val(d, '营销和销售成本总和', team));
    const misc = -(val(d, '杂费成本总和', team));
    const dep = -((val(d, '厂房', team) || 0) + (val(d, '机器', team) || 0));
    const intInc = val(d, '利息收入', team);
    const intExp = -((val(d, '长期贷款利息', team) || 0) + (val(d, '短期贷款利息', team) || 0));
    const tax = -(val(d, '直接税', team) || 0);

    const steps = [['净销售额', rev, 'total']];
    if (vc) steps.push(['变动成本', vc, 'delta']);
    if (mk) steps.push(['营销费用', mk, 'delta']);
    if (misc) steps.push(['杂费', misc, 'delta']);
    if (dep) steps.push(['折旧', dep, 'delta']);
    if (intInc) steps.push(['利息收入', intInc, 'delta']);
    if (intExp) steps.push(['利息支出', intExp, 'delta']);
    const net = val(d, '本回合利润', team);
    if (!net && !tax) steps.push(['本回合利润', null, 'total']);

    const cats = [];
    const base = [];
    const up = [];
    const down = [];
    const total = [];
    let run = 0;
    const lastLabel = '本回合利润';
    steps.forEach(([n, v, kind]) => {
      cats.push(n);
      if (kind === 'total') {
        base.push(0); up.push(0); down.push(0); total.push(v == null ? run : v);
        run = v == null ? run : v;
      } else {
        base.push(v >= 0 ? run : run + v);
        up.push(v >= 0 ? v : null);
        down.push(v < 0 ? -v : null);
        total.push(null);
        run += v;
      }
    });
    if (tax || net) {
      cats.push(tax ? '税费' : '税后净利');
      if (tax) {
        base.push(run + tax); up.push(null); down.push(-tax); total.push(null); run += tax;
      }
      cats.push(lastLabel);
      base.push(0); up.push(0); down.push(0); total.push(net || run);
    }

    c.setOption({
      backgroundColor: 'transparent',
      grid: Object.assign({}, baseGrid, { bottom: 74, top: 30 }),
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow' }, backgroundColor: '#0e1725', borderColor: '#2c3d52',
        textStyle: { color: '#e6edf6', fontSize: 12 },
        formatter: (ps) => {
          const p = ps[0];
          const i = p.dataIndex;
          const v = total[i] != null ? total[i] : (up[i] != null ? up[i] : -(down[i] || 0));
          return '<b>' + cats[i] + '</b><br>' + fmt(v, 0);
        }
      },
      legend: { bottom: 0, data: ['增加', '减少', '合计'], textStyle: { color: '#9fb0c6', fontSize: 11 }, itemWidth: 10, itemHeight: 8 },
      xAxis: { type: 'category', data: cats, axisLabel: Object.assign({}, AXT, { rotate: 30, color: '#9fb0c6' }), axisLine: AXISLINE, axisTick: { show: false } },
      yAxis: { type: 'value', axisLabel: Object.assign({ formatter: fmtShort }, AXT), axisLine: AXISLINE, splitLine: SPLIT },
      series: [
        { name: 'base', type: 'bar', stack: 'w', itemStyle: { color: 'transparent' }, emphasis: { itemStyle: { color: 'transparent' } }, data: base, silent: true },
        {
          name: '增加', type: 'bar', stack: 'w', itemStyle: { color: '#34d399', borderRadius: 2 }, data: up,
          label: { show: true, position: 'top', color: '#7ee2b8', fontSize: 10, formatter: (p) => (p.value == null ? '' : '+' + fmtShort(p.value)) }
        },
        {
          name: '减少', type: 'bar', stack: 'w', itemStyle: { color: '#f87171', borderRadius: 2 }, data: down,
          label: { show: true, position: 'top', color: '#f9a3a3', fontSize: 10, formatter: (p) => (p.value == null ? '' : '-' + fmtShort(p.value)) }
        },
        {
          name: '合计', type: 'bar', stack: 'w', itemStyle: { color: '#22d3ee', borderRadius: 2 }, data: total,
          label: { show: true, position: 'top', color: '#8ce8f7', fontSize: 10.5, fontWeight: 600, formatter: (p) => (p.value == null ? '' : fmtShort(p.value)) }
        }
      ]
    }, true);
  }

  /* =========================================================
     视图：决策卡（Balanced-Scorecard 式四维加权打分 + 判据雪花）
     ========================================================= */

  /** 从数据集里取一列数值；scope: first(取首个命中) / pnl(损益表内精确标签并相加) / all(全表命中并汇总) */
  function seriesFrom(d, spec) {
    const rows = [];
    (spec.labels || []).forEach((lab) => {
      if (spec.scope === 'pnl') {
        const P = pnlCtx(d);
        if (P && P.has(lab)) { rows.push((t) => P.get(lab, t)); return; }
      }
      if (spec.scope === 'all') {
        const exact = [], loose = [];
        d.metrics.forEach((m) => {
          if (spec.g && (m.group || '').indexOf(spec.g) < 0) return;   // 限定在某个数据块内，避免重复计数
          const path = (m.group || '') + ' ' + (m.section || '') + ' ' + m.label;
          const push = (arr) => arr.push((t) => (m.values[t] == null ? null : m.values[t]));
          if ((m.label || '').trim() === lab) push(exact);
          else if (path.indexOf(lab) >= 0) push(loose);
        });
        // 先按 label 精确匹配；没有才退回到“路径包含”，避免分节名误命中（如「营销和质量管理支出」里的 质量管理）
        const use = exact.length ? exact : loose;
        use.forEach((fn) => rows.push(fn));
        return;
      }
      const m = findMetric(d, [lab]);
      if (m) rows.push((t) => (m.values[t] == null ? null : m.values[t]));
    });
    if (!rows.length) return null;
    const values = {};
    d.teams.forEach((t) => {
      const vs = rows.map((f) => f(t)).filter((v) => v != null);
      if (!vs.length) { values[t] = null; return; }
      const agg = spec.agg || 'first';
      values[t] = agg === 'sum' ? vs.reduce((a, b) => a + b, 0)
        : agg === 'avg' ? vs.reduce((a, b) => a + b, 0) / vs.length
          : vs[0];
    });
    return values;
  }

  /** 组内百分位打分：最好=100，最差=0；dir=-1 表示越小越好 */
  function pctScore(values, dir, teams) {
    const pairs = teams.filter((t) => values[t] != null).map((t) => ({ t: t, v: values[t] }));
    pairs.sort((a, b) => a.v - b.v);
    const n = pairs.length;
    const out = {};
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && Math.abs(pairs[j + 1].v - pairs[i].v) < 1e-9) j++;
      const pos = (i + j) / 2;                       // 并列取平均名次
      let sc = n > 1 ? (pos / (n - 1)) * 100 : 50;
      if (dir < 0) sc = 100 - sc;
      for (let k = i; k <= j; k++) out[pairs[k].t] = sc;
      i = j + 1;
    }
    return out;
  }

  const BSC_DIMS = [
    {
      key: 'profit', name: '盈利', color: '#34d399', weight: 32, items: [
        { labels: ['累计收益'], dir: 1 },
        { labels: ['净利润率'], dir: 1 },
        { labels: ['毛利率'], dir: 1 },
        { labels: ['股东权益回报率', 'ROE'], dir: 1 },
        { labels: ['已动用资本回报率', 'ROCE'], dir: 1 }
      ]
    },
    {
      key: 'scale', name: '规模', color: '#3b82f6', weight: 24, items: [
        { labels: ['营业收入净额', '净销售额'], dir: 1 },
        { labels: ['市场份额'], scope: 'all', agg: 'avg', dir: 1 },
        { labels: ['广告'], dir: 1 },
        { labels: ['客户关怀'], dir: 1 }
      ]
    },
    {
      key: 'cost', name: '成本效率', color: '#f5b942', weight: 26, items: [
        { labels: ['单位可变生产成本'], dir: -1 },
        { labels: ['销售成本/销售收入'], dir: -1 },
        { labels: ['营销和销售成本总和'], scope: 'pnl', dir: -1 },
        { labels: ['杂费成本总和'], scope: 'pnl', dir: -1 }
      ]
    },
    {
      key: 'risk', name: '资金', color: '#f87171', weight: 18, items: [
        { labels: ['净现金'], dir: 1 },
        { labels: ['流动比率'], dir: 1 },
        { labels: ['产权比例'], dir: 1 },           // 权益/资产，越高越稳
        { labels: ['长期贷款利息', '短期贷款利息'], scope: 'pnl', agg: 'sum', dir: -1 }
      ]
    }
  ];

  const SNOW_AXES = [
    {
      axis: '盈利', checks: [
        { label: '累计收益 > 0', labels: ['累计收益'], cmp: 'gt', ref: 0 },
        { label: '净利润率 ≥ 中位', labels: ['净利润率'], cmp: 'gt', ref: 'median' },
        { label: '毛利率 ≥ 中位', labels: ['毛利率'], cmp: 'gt', ref: 'median' },
        { label: 'ROE ≥ 中位', labels: ['股东权益回报率', 'ROE'], cmp: 'gt', ref: 'median' },
        { label: 'EBIT > 0', labels: ['息税前利润'], cmp: 'gt', ref: 0 }
      ]
    },
    {
      axis: '规模', checks: [
        { label: '收入 ≥ 中位', labels: ['营业收入净额', '净销售额'], cmp: 'gt', ref: 'median' },
        { label: '市场份额 ≥ 中位', labels: ['市场份额'], scope: 'all', agg: 'avg', cmp: 'gt', ref: 'median' },
        { label: '广告 ≥ 中位', labels: ['广告'], cmp: 'gt', ref: 'median' },
        { label: '客户关怀 ≥ 中位', labels: ['客户关怀'], cmp: 'gt', ref: 'median' },
        { label: '质量投入 ≥ 中位', labels: ['质量管理'], cmp: 'gt', ref: 'median' }
      ]
    },
    {
      axis: '成本', checks: [
        { label: '单位可变成本 ≤ 中位', labels: ['单位可变生产成本'], cmp: 'lt', ref: 'median' },
        { label: '销售成本率 ≤ 中位', labels: ['销售成本/销售收入'], cmp: 'lt', ref: 'median' },
        { label: '营销率 ≤ 中位', labels: ['营销和销售成本总和'], scope: 'pnl', cmp: 'lt', ref: 'median' },
        { label: '杂费率 ≤ 中位', labels: ['杂费成本总和'], scope: 'pnl', cmp: 'lt', ref: 'median' },
        { label: '利息支出 ≤ 中位', labels: ['长期贷款利息', '短期贷款利息'], scope: 'pnl', agg: 'sum', cmp: 'lt', ref: 'median' }
      ]
    },
    {
      axis: '资金', checks: [
        { label: '净现金 > 0', labels: ['净现金'], cmp: 'gt', ref: 0 },
        { label: '流动比率 ≥ 中位', labels: ['流动比率'], cmp: 'gt', ref: 'median' },
        { label: '权益率 ≥ 40%（手册建议 40–60%）', labels: ['产权比例'], cmp: 'gte', ref: 40 },
        { label: '无短期贷款', labels: ['短期贷款'], cmp: 'lte', ref: 0 },
        { label: '现金 ≥ 中位', labels: ['现金及现金等价物'], cmp: 'gt', ref: 'median' }
      ]
    },
    {
      axis: '资产', checks: [
        { label: '期末库存 ≤ 中位', labels: ['期末库存'], scope: 'all', agg: 'sum', cmp: 'lt', ref: 'median' },
        { label: '未满足需求 ≤ 中位', labels: ['未满足需求'], scope: 'all', agg: 'sum', cmp: 'lt', ref: 'median' },
        { label: '资本支出 ≥ 中位', labels: ['资本支出总计'], cmp: 'gt', ref: 'median' },
        { label: '固定资产 ≥ 中位', labels: ['固定资产总和'], cmp: 'gt', ref: 'median' },
        { label: '成品库存 ≤ 中位', labels: ['成品库存'], cmp: 'lt', ref: 'median' }
      ]
    }
  ];

  /** 权重预设：前三套有明确口径，后两套按比赛阶段 */
  const WEIGHT_PRESETS = [
    { key: 'std', name: '默认', w: { profit: 32, scale: 24, cost: 26, risk: 18 }, why: '按 Cesim 官方排名口径（累计股东回报）为主、成本为可控杠杆的经验配比' },
    { key: 'equal', name: '等权 25×4', w: { profit: 25, scale: 25, cost: 25, risk: 25 }, why: 'Capsim 课堂最常见的默认设置，不预设哪一维更重要' },
    { key: 'official', name: '纯排名口径', w: { profit: 100, scale: 0, cost: 0, risk: 0 }, why: '对齐 Cesim 的获胜标准：只看累计股东回报/累计利润' },
    { key: 'early', name: '前期·抢位', w: { profit: 20, scale: 30, cost: 20, risk: 30 }, why: '开局要铺产能抢份额，短期亏损正常，先保证不断粮' },
    { key: 'late', name: '后期·收利润', w: { profit: 55, scale: 15, cost: 20, risk: 10 }, why: '最后两回合累计收益定生死，利润权重压倒性' }
  ];

  /** 用任意权重重算总分（分数已算好，只是加权） */
  function totalFromScores(dims, wmap) {
    const out = {};
    const teams = Object.keys(dims[0] ? dims[0].score : {});
    teams.forEach((t) => {
      let s = 0, w = 0;
      dims.forEach((dim) => {
        const wt = wmap[dim.key] == null ? 0 : wmap[dim.key];
        if (dim.score[t] == null || !wt) return;
        s += dim.score[t] * wt;
        w += wt;
      });
      out[t] = w ? s / w : null;
    });
    return out;
  }

  function rankList(obj) {
    return Object.keys(obj).filter((t) => obj[t] != null).sort((a, b) => obj[b] - obj[a]);
  }

  const W_KEY = 'cesim-viz-bsc-w-v1';
  function loadWeights() {
    try {
      const raw = localStorage.getItem(W_KEY);
      if (!raw) return;
      const w = JSON.parse(raw) || {};
      BSC_DIMS.forEach((d) => { if (typeof w[d.key] === 'number') d.weight = w[d.key]; });
    } catch (e) { /* ignore */ }
  }
  function saveWeights() {
    try {
      const w = {};
      BSC_DIMS.forEach((d) => { w[d.key] = d.weight; });
      localStorage.setItem(W_KEY, JSON.stringify(w));
    } catch (e) { /* ignore */ }
  }

  function median(arr) {
    const a = arr.filter((v) => v != null).slice().sort((x, y) => x - y);
    if (!a.length) return null;
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  /** 计算四维得分 + 总分 */
  function bscCtx(d) {
    const teams = d.teams;
    const dims = BSC_DIMS.map((dim) => {
      const perItem = dim.items.map((it) => {
        const vals = seriesFrom(d, it);
        if (!vals) return null;
        const usable = teams.some((t) => vals[t] != null);
        if (!usable) return null;
        return pctScore(vals, it.dir, teams);
      }).filter(Boolean);
      const score = {};
      teams.forEach((t) => {
        const ss = perItem.map((p) => p[t]).filter((v) => v != null);
        score[t] = ss.length ? ss.reduce((a, b) => a + b, 0) / ss.length : null;
      });
      return { key: dim.key, name: dim.name, color: dim.color, weight: dim.weight, score: score, n: perItem.length };
    });

    const wsum = dims.reduce((s, x) => s + (x.weight || 0), 0) || 1;
    const total = {};
    teams.forEach((t) => {
      let s = 0, w = 0;
      dims.forEach((dim) => {
        if (dim.score[t] == null) return;
        s += dim.score[t] * dim.weight;
        w += dim.weight;
      });
      total[t] = w ? s / w : null;
    });
    return { dims: dims, total: total, wsum: wsum };
  }

  /** 判据评估结果：[{axis, label, pass:{team:true/false/null}}] */
  function snowCtx(d) {
    const teams = d.teams;
    const out = [];
    SNOW_AXES.forEach((ax) => {
      const rows = [];
      ax.checks.forEach((ck) => {
        const vals = seriesFrom(d, ck);
        if (!vals) { return; }
        const arr = teams.map((t) => vals[t]).filter((v) => v != null);
        if (arr.length < 3) return;
        const ref = ck.ref === 'median' ? median(arr) : ck.ref;
        const pass = {};
        teams.forEach((t) => {
          const v = vals[t];
          if (v == null || ref == null) { pass[t] = null; return; }
          const eps = 1e-9;
          if (ck.cmp === 'gt') pass[t] = v > ref + eps;
          else if (ck.cmp === 'gte') pass[t] = v >= ref - eps;
          else if (ck.cmp === 'lt') pass[t] = v < ref - eps;
          else if (ck.cmp === 'lte') pass[t] = v <= ref + eps;
          else pass[t] = null;
        });
        rows.push({ axis: ax.axis, label: ck.label, pass: pass, ref: ref });
      });
      if (rows.length) out.push({ axis: ax.axis, rows: rows });
    });
    return out;
  }

  /** 四维加权卡 + 口径预设（挂在总览） */
  function renderBscCards(d) {
    const teams = d.teams;
    const me = d.me || '';

    const B = bscCtx(d);
    const rankOf = (obj) => teams.slice().filter((t) => obj[t] != null)
      .sort((a, b) => obj[b] - obj[a]);

    const totalRank = rankOf(B.total);
    const myTotal = B.total[me];
    const myPos = totalRank.indexOf(me) + 1;

    /* ---- 口径预设 + 敏感性 ---- */
    const wmap = {};
    BSC_DIMS.forEach((x) => { wmap[x.key] = x.weight; });
    const matched = WEIGHT_PRESETS.find((pr) => BSC_DIMS.every((x) => Math.abs((pr.w[x.key] || 0) - x.weight) < 0.01));
    const totalWith = (w) => totalFromScores(B.dims, w);
    const rankIn = (obj) => rankList(obj).indexOf(me) + 1;
    const nTeams = rankList(B.total).length;
    const rEq = rankIn(totalWith({ profit: 25, scale: 25, cost: 25, risk: 25 }));
    const cumM = findMetric(d, K.cum);
    const rCum = cumM ? rankIn(cumM.values) : null;
    const gapWarn = (rCum && myPos && Math.abs(rCum - myPos) >= 2);

    $('#bsc-presets').innerHTML =
      '<span class="lab">权重口径</span>' +
      WEIGHT_PRESETS.map((pr) =>
        '<button data-preset="' + pr.key + '" class="' + (matched && matched.key === pr.key ? 'on' : '') + '" title="' + esc(pr.why) + '">' + pr.name + '</button>'
      ).join('') +
      '<span class="sens">同一份数据换口径：当前第 <b>' + myPos + '</b>/' + nTeams +
      (rCum ? ' · 纯累计收益第 <b>' + rCum + '</b>/' + nTeams : '') +
      ' · 等权第 <b>' + rEq + '</b>/' + nTeams +
      (gapWarn ? ' <span class="warn">← 你现在优化的口径和官方排名不一致</span>' : '') +
      '</span>';

    $('#bsc-presets').querySelectorAll('button[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pr = WEIGHT_PRESETS.find((x) => x.key === btn.getAttribute('data-preset'));
        if (!pr) return;
        BSC_DIMS.forEach((x) => { x.weight = pr.w[x.key] == null ? 0 : pr.w[x.key]; });
        saveWeights();
        renderBscCards(d);
      });
    });

    $('#bsc-cards').innerHTML = B.dims.map((dim) => {
      const rk = rankOf(dim.score);
      const pos = rk.indexOf(me) + 1;
      const lead = rk.length ? dim.score[rk[0]] : null;
      const mine = dim.score[me];
      const gap = (mine != null && lead != null) ? lead - mine : null;
      return '<div class="bsc-card" style="--c:' + dim.color + '">' +
        '<div class="top"><span class="nm">' + dim.name + ' <span class="pill">' + dim.n + ' 项</span></span>' +
        '<span class="wt">权重<input type="number" min="0" max="100" step="1" data-w="' + dim.key + '" value="' + dim.weight + '">%</span></div>' +
        '<div class="sc">' + (mine == null ? '—' : mine.toFixed(0)) + '<small>/100</small></div>' +
        '<div class="rk">' + (pos ? ('第 <b>' + pos + '</b> / ' + rk.length + ' 名') : '—') +
        (gap == null ? '' : (gap > 0.5 ? ' · <span class="dn">差 ' + gap.toFixed(0) + ' 分</span>'
          : (pos === 1 ? ' · <span class="up">第一</span>' : ' · <span class="up">与第一同分</span>'))) + '</div>' +
        '<div class="bar"><i style="width:' + (mine == null ? 0 : Math.max(2, mine)) + '%"></i></div>' +
        '</div>';
    }).join('') +
      '<div class="bsc-card" style="--c:#22d3ee">' +
      '<div class="top"><span class="nm">加权总分</span><span class="wt">四维合计</span></div>' +
      '<div class="sc">' + (myTotal == null ? '—' : myTotal.toFixed(1)) + '<small>/100</small></div>' +
      '<div class="rk">' + (myPos ? ('第 <b>' + myPos + '</b> / ' + totalRank.length + ' 名') : '—') +
      (totalRank.length && totalRank[0] !== me ? ' · 第一 ' + totalRank[0] + ' ' + B.total[totalRank[0]].toFixed(1) : '') + '</div>' +
      '<div class="bar"><i style="width:' + (myTotal == null ? 0 : Math.max(2, myTotal)) + '%;background:#22d3ee"></i></div>' +
      '</div>';

    $('#bsc-cards').querySelectorAll('input[data-w]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const key = inp.getAttribute('data-w');
        const v = Math.max(0, Math.min(100, parseFloat(inp.value) || 0));
        const dim = BSC_DIMS.find((x) => x.key === key);
        if (dim) dim.weight = v;
        saveWeights();
        renderBscCards(d);
      });
    });
  }

  /** 判据清单（挂在诊断页） */
  function renderSnowTable(d) {
    const teams = d.teams;
    const me = d.me || '';
    const S5 = snowCtx(d);
    const wrap = $('#snow-table');
    if (!S5.length) { wrap.innerHTML = '<div class="empty"><b>无数据</b></div>'; return; }
    let html = '<table class="ck"><thead><tr><th>判据</th>' +
      teams.map((t) => '<th>' + esc(t) + (t === me ? ' ★' : '') + '</th>').join('') + '</tr></thead><tbody>';
    S5.forEach((ax) => {
      const header = '<tr class="axis"><td colspan="' + (teams.length + 1) + '">' + esc(ax.axis) + '</td></tr>';
      html += header;
      ax.rows.forEach((r) => {
        html += '<tr><td>' + esc(r.label) + '</td>' + teams.map((t) => {
          const p = r.pass[t];
          const cls = p === true ? 'ok' : p === false ? 'no' : 'na';
          const ch = p === true ? '✓' : p === false ? '✗' : '·';
          return '<td class="' + cls + (t === me ? ' meh' : '') + '">' + ch + '</td>';
        }).join('') + '</tr>';
      });
    });
    html += '</tbody></table>';
    wrap.innerHTML = html;
  }


  /* =========================================================
     视图：行动台（诊断规则 → 对应决策页的处方）
     ========================================================= */

  /** 影射派生指标：产能利用率、折旧率、价格名次、单位均价等 */
  function diagData(d) {
    const teams = d.teams;
    const raw = {};
    const put = (k, spec) => { const v = seriesFrom(d, spec); if (v) raw[k] = v; };
    put('rev', { labels: ['营业收入净额', '净销售额'] });
    put('gm', { labels: ['毛利率'] });
    put('opm', { labels: ['经营利润率', '息税前利润%'] });
    put('npm', { labels: ['净利润率'] });
    put('profit', { labels: ['本回合利润', '净利润'] });
    put('cum', { labels: ['累计收益'] });
    put('roe', { labels: ['股东权益回报率', 'ROE'] });
    put('cap', { labels: ['生产能力'], scope: 'all', agg: 'sum' });
    put('prod', { labels: ['生产规模'], scope: 'all', agg: 'sum' });
    put('unmet', { labels: ['未满足需求'], scope: 'all', agg: 'sum', g: '物流报告' });
    put('inv', { labels: ['期末库存'], scope: 'all', agg: 'sum', g: '市场报告' });
    put('share', { labels: ['市场份额'], scope: 'all', agg: 'avg', g: '市场报告' });
    put('ad', { labels: ['广告'], scope: 'all', agg: 'first', g: '概要' });
    put('care', { labels: ['客户关怀'], scope: 'all', agg: 'first', g: '概要' });
    put('qual', { labels: ['质量管理'], scope: 'all', agg: 'first', g: '概要' });
    put('cash', { labels: ['现金及现金等价物'], scope: 'all', agg: 'first', g: '概要' });
    put('loan', { labels: ['短期贷款'], scope: 'all', agg: 'first', g: '概要' });
    put('netCash', { labels: ['净现金'], scope: 'all', agg: 'first', g: '概要' });
    put('eff', { labels: ['生产效率'], scope: 'all', agg: 'avg' });
    put('qty', { labels: ['各市场总销售'], scope: 'all', agg: 'sum' });
    put('shift', { labels: ['换班班数'], scope: 'all', agg: 'avg' });
    put('price', { labels: ['每单位价格'], scope: 'all', agg: 'avg' });
    put('dep', { labels: ['厂房', '机器'], scope: 'pnl', agg: 'sum' });
    put('inte', { labels: ['长期贷款利息', '短期贷款利息'], scope: 'pnl', agg: 'sum' });
    put('invCost', { labels: ['库存持有成本'], scope: 'pnl' });

    const der = {};
    const mk = (k, fn) => { der[k] = {}; teams.forEach((t) => { der[k][t] = fn(t); }); };
    mk('util', (t) => (raw.cap && raw.prod && raw.cap[t]) ? (raw.prod[t] || 0) / raw.cap[t] : null);
    mk('idle', (t) => (raw.cap && raw.prod && raw.cap[t]) ? Math.max(0, raw.cap[t] - (raw.prod[t] || 0)) : null);
    mk('depRate', (t) => (raw.dep && raw.rev && raw.rev[t]) ? raw.dep[t] / raw.rev[t] : null);
    mk('intRate', (t) => (raw.inte && raw.rev && raw.rev[t]) ? raw.inte[t] / raw.rev[t] : null);
    mk('unitPrice', (t) => (raw.rev && raw.qty && raw.qty[t]) ? raw.rev[t] / raw.qty[t] : null);
    mk('invRate', (t) => (raw.inv && raw.prod && raw.prod[t]) ? (raw.inv[t] || 0) / raw.prod[t] : null);

    const cells = d.metrics.filter((m) => /每单位价格/.test((m.group || '') + ' ' + (m.section || '')));
    mk('priceRank', (t) => {
      const rs = cells.map((c) => {
        const arr = teams.filter((x) => c.values[x] != null).sort((a, b) => c.values[a] - c.values[b]);
        return arr.indexOf(t) + 1;
      }).filter((r) => r > 0);
      return rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null;
    });
    return { teams, raw, der };
  }

  const NA = { na: true };   // 不适用：既不列入待改，也不列入达标

  const rankPos = (values, team, asc) => {
    const arr = Object.keys(values).filter((x) => values[x] != null).sort((a, b) => asc ? values[a] - values[b] : values[b] - values[a]);
    return { pos: arr.indexOf(team) + 1, n: arr.length };
  };

  /** 产能瓶颈：每个产区的生产能力受厂房或机器限制，扩产要加对东西 */
  function capacityBottleneck(d, team) {
    const rows = [];
    d.metrics.forEach((m) => {
      if ((m.group || '').indexOf('生产报告') < 0) return;
      if (!/厂房产能|机器产能|生产能力/.test(m.label)) return;
      const region = m.section || '';
      if (!rows.some((r) => r.region === region)) rows.push({ region: region, cap: null, plant: null, machine: null });
      const r = rows.find((x) => x.region === region);
      const v = m.values[team];
      if (v == null) return;
      if (/厂房产能/.test(m.label)) r.plant = v;
      else if (/机器产能/.test(m.label)) r.machine = v;
      else r.cap = v;
    });
    return rows.filter((r) => r.cap != null).map((r) => {
      const plantBound = r.plant != null && r.plant <= (r.machine == null ? Infinity : r.machine);
      return {
        region: r.region, cap: r.cap, plant: r.plant, machine: r.machine,
        bound: r.machine == null ? '厂房' : (plantBound ? '厂房' : '机器'),
        detail: r.region + '卡在' + (r.machine == null ? '厂房' : (plantBound ? '厂房' : '机器')) +
          '（厂房 ' + fmt(r.plant, 0) + ' / 机器 ' + fmt(r.machine, 0) + '，可用 ' + fmt(r.cap, 0) + '）'
      };
    });
  }

  /** 规则集：每条要么返回一条发现，要么返回 null（视为已达标） */
  const DIAG_RULES = [
    {
      id: 'idle', name: '产能利用率', needs: ['cap', 'prod'],
      run: (c) => {
        const t = c.t, util = c.der.util[t], cap = c.raw.cap[t], prod = c.raw.prod[t] || 0;
        if (util == null || util >= 0.96) return null;
        const capMed = c.med('cap');
        if (capMed != null && cap < capMed) return NA;      // 小厂没跑满不算问题
        const idle = cap - prod;
        const up = c.der.unitPrice[t], gm = c.raw.gm ? c.raw.gm[t] : null;
        const opp = (up && gm != null) ? idle * up * gm / 100 : null;
        const others = c.teams.filter((x) => x !== t && c.der.util[x] != null).map((x) => c.der.util[x]);
        const sev = (opp != null && c.raw.cum && c.raw.cum[t]) ? (opp > Math.abs(c.raw.cum[t]) * 0.5 ? '高' : '中') : '中';
        return {
          area: '生产 / 销售', sev: sev, impact: opp || 0,
          title: '产能空转：设备投了，活没干满',
          ev: [
            '产能 <b>' + fmt(cap, 0) + '</b> 千单位，实际生产 <b>' + fmt(prod, 0) + '</b>，利用率 <b>' + (util * 100).toFixed(0) + '%</b>',
            '对手平均 <b>' + (mean(others) * 100).toFixed(0) + '%</b>' +
            (c.raw.shift && c.raw.shift[t] != null
              ? '；只开到 <b>' + fmt(c.raw.shift[t], 2) + '</b> 班（满产＝3 班，班次由产量决定，不是你能直接设的）'
              : ''),
            '空转 <b>' + fmt(idle, 0) + '</b> 千单位产能，折旧照付',
            (function () { const b = capacityBottleneck(c.d, t); return b.length ? '扩产瓶颈：' + b.map((x) => x.detail).join('；') : ''; })()
          ],
          act: '生产页把产量提到产能上限（班次会自动加到 3 班），同时销售页降价或加广告把需求填上；判断需求上不去就本回合停止扩产',
          imp: opp != null ? '按当前均价与毛利率，空转产能的机会成本 ≈ <b>' + fmtShort(opp) + '</b> 千欧元' : ''
        };
      }
    },
    {
      id: 'wall', name: '产能是否撞顶', needs: ['cap', 'prod', 'unmet'],
      run: (c) => {
        const t = c.t, util = c.der.util[t], unmet = c.raw.unmet[t] || 0;
        if (util == null || util < 0.98) return NA;         // 没撞顶，交给产能空转那条
        if (unmet <= 0) return null;
        const medUn = c.med('unmet');
        if (medUn != null && unmet <= medUn) return null;
        const up = c.der.unitPrice[t], gm = c.raw.gm ? c.raw.gm[t] : null;
        const opp = (up && gm != null) ? unmet * up * gm / 100 : null;
        return {
          area: '生产', sev: '高', impact: opp || 0,
          title: '产能撞顶，有单接不住',
          ev: [
            '未满足需求 <b>' + fmt(unmet, 1) + '</b> 千单位，产能利用率 <b>' + (util * 100).toFixed(0) + '%</b>',
            '全场未满足需求中位 ' + fmt(medUn, 1) + ' 千单位'
          ],
          act: '生产页：加机器/厂房，或加换班班数（先算加班与扩产哪个摊薄更划算）；物流页：有限产能优先供高毛利市场',
          imp: opp != null ? '补上这部分缺口 ≈ <b>' + fmtShort(opp) + '</b> 千欧元 贡献（粗估）' : ''
        };
      }
    },
    {
      id: 'inv', name: '库存积压', needs: ['inv', 'prod'],
      run: (c) => {
        const t = c.t, inv = c.raw.inv[t] || 0, rate = c.der.invRate[t];
        if (!inv || rate == null || rate < 0.05) return null;
        const cost = c.raw.invCost ? c.raw.invCost[t] : null;
        return {
          area: '物流 / 销售', sev: rate > 0.15 ? '高' : '中', impact: cost || 0,
          title: '库存在堆：钱压在货上',
          ev: [
            '期末库存 <b>' + fmt(inv, 1) + '</b> 千单位，相当于 <b>' + (rate * 100).toFixed(0) + '%</b> 的当期产量',
            cost != null ? '库存持有成本 <b>' + fmtShort(cost) + '</b> 千欧元' : '库存持有成本未取到'
          ],
          act: '销售页：滞销型号降价清库；生产页：下回合减产；物流页：把库存调拨到还有未满足需求的市场',
          imp: '压货占用现金＋持有成本，属于可以立刻回收的一笔钱'
        };
      }
    },
    {
      id: 'overinvest', name: '折旧负担', needs: ['rev'],
      run: (c) => {
        const t = c.t, rate = c.der.depRate[t], med = c.med('depRate');
        if (rate == null || med == null || rate <= med * 1.15) return null;
        const util = c.der.util[t];
        if (util != null && util >= 0.95) return null;   // 跑满了就不算过度投资
        const waste = (rate - med) * c.raw.rev[t];
        return {
          area: '生产', sev: '高', impact: waste,
          title: '折旧率高于中位，产能却没跑满',
          ev: [
            '折旧占收入 <b>' + (rate * 100).toFixed(1) + '%</b>，全场中位 ' + (med * 100).toFixed(1) + '%',
            '产能利用率仅 <b>' + (util * 100).toFixed(0) + '%</b>，投资没转成销量'
          ],
          act: '生产页：本回合冻结新增机器/厂房，先把现有产能跑满；下回合再评估扩产',
          imp: '多背的折旧 ≈ <b>' + fmtShort(waste) + '</b> 千欧元'
        };
      }
    },
    {
      id: 'price', name: '价格与份额匹配', needs: ['share'],
      run: (c) => {
        const t = c.t, pr = c.der.priceRank[t], share = c.raw.share[t];
        if (pr == null || share == null) return null;
        const sp = rankPos(c.raw.share, t, false);
        if (pr > 3.5 || sp.pos <= sp.n / 2) return null;      // 只有"够便宜但份额不高"才报
        const up = c.der.unitPrice[t], qty = c.raw.qty ? c.raw.qty[t] : null;
        const medUp = c.med('unitPrice');
        const lose = (up != null && qty != null && medUp != null) ? (medUp - up) * qty : null;
        return {
          area: '销售', sev: '高', impact: lose || 0,
          title: '价格压到最低档，份额却没换来',
          ev: [
            '价格排名 <b>第 ' + pr.toFixed(1) + ' 低 / ' + sp.n + '</b>（1＝最便宜）',
            '市场份额排名 第 ' + sp.pos + ' / ' + sp.n + '，低于中位水平',
            '均价 <b>' + fmt(up, 1) + '</b> vs 全场 ' + fmt(medUp, 1) + ' 千欧元/千单位'
          ],
          act: '销售页：停止降价，把钱转到客户关怀与交付；需求页：确认目标市场的需求预测是不是判错了',
          imp: lose != null ? '以低于中位的价格卖出 ' + fmt(qty, 0) + ' 千单位，少收 ≈ <b>' + fmtShort(lose) + '</b> 千欧元' : ''
        };
      }
    },
    {
      id: 'headroom', name: '提价空间', needs: ['share', 'unmet'],
      run: (c) => {
        const t = c.t, pr = c.der.priceRank[t], unmet = c.raw.unmet[t] || 0;
        if (pr == null) return NA;
        if (unmet <= 0) return NA;                            // 没有缺口就谈不上提价
        const n = rankPos(c.raw.share, t, false).n;
        if (pr < n - 2) return null;                          // 价格已在前列，不需要提价
        const up = c.der.unitPrice[t], qty = c.raw.qty ? c.raw.qty[t] : null;
        const gain = (up != null && qty != null) ? qty * up * 0.04 : null;
        return {
          area: '销售', sev: '中', impact: gain || 0,
          title: '缺货还报低价：有提价空间',
          ev: [
            '价格排名 第 ' + pr.toFixed(1) + ' / ' + n + '（越高越贵）',
            '同时还有 <b>' + fmt(unmet, 1) + '</b> 千单位需求没被满足'
          ],
          act: '销售页：对供不应求的市场提价 3–5%，用短缺换利润率，不必追求满份额',
          imp: gain != null ? '提价 4% 约增利 <b>' + fmtShort(gain) + '</b> 千欧元（销量不下滑的前提下）' : ''
        };
      }
    },
    {
      id: 'margin', name: '毛利与份额', needs: ['gm', 'share'],
      run: (c) => {
        const t = c.t, gm = c.raw.gm[t], share = c.raw.share[t];
        if (gm == null || share == null) return null;
        const medGm = c.med('gm'), medShare = c.med('share');
        if (medGm == null || medShare == null || gm <= medGm || share >= medShare) return null;
        return {
          area: '销售', sev: '低', impact: 0,
          title: '毛利高于中位但份额偏低：有降价换量的空间',
          ev: [
            '毛利率 <b>' + gm.toFixed(1) + '%</b>，中位 ' + medGm.toFixed(1) + '%',
            '市场份额 <b>' + share.toFixed(1) + '%</b>，中位 ' + medShare.toFixed(1) + '%'
          ],
          act: '销售页：先算盈亏平衡点，再让出部分毛利换量；产能跑满时这条不适用',
          imp: ''
        };
      }
    },
    {
      id: 'mkt', name: '营销投入产出', needs: ['ad', 'share'],
      run: (c) => {
        const t = c.t, ad = c.raw.ad[t], share = c.raw.share[t];
        if (ad == null || share == null) return null;
        const medAd = c.med('ad'), medShare = c.med('share');
        if (medAd == null || medShare == null || ad <= medAd || share >= medShare) return null;
        return {
          area: '销售', sev: '中', impact: 0,
          title: '广告投得多，份额没起来',
          ev: [
            '广告 <b>' + fmtShort(ad) + '</b> 千欧元（高于中位 ' + fmtShort(medAd) + '）',
            '市场份额 <b>' + share.toFixed(1) + '%</b> 仍低于中位 ' + medShare.toFixed(1) + '%'
          ],
          act: '销售页：营销不是当前瓶颈，先查价格竞争力与交付（未满足需求）；需求页确认市场是不是押错了',
          imp: ''
        };
      }
    },
    {
      id: 'cash', name: '现金安全垫', needs: ['cash'],
      run: (c) => {
        const t = c.t, cash = c.raw.cash[t];
        if (cash == null) return null;
        const med = c.med('cash');
        const loan = c.raw.loan ? (c.raw.loan[t] || 0) : 0;
        const netc = c.raw.netCash ? c.raw.netCash[t] : null;
        const bad = (med != null && cash < med * 0.35) || (netc != null && netc < 0);
        if (!bad) return null;
        return {
          area: '财务', sev: '高', impact: Math.abs(netc || 0),
          title: '现金垫子太薄，一个意外就断粮',
          ev: [
            '现金及等价物 <b>' + fmtShort(cash) + '</b> 千欧元，全场中位 ' + fmtShort(med),
            loan ? '同时背着短期贷款 <b>' + fmtShort(loan) + '</b> 千欧元' : '没有短贷，但现金仅够维持',
            netc != null ? '净现金 <b>' + fmtShort(netc) + '</b>' : ''
          ],
          act: '财务页：本回合先回收现金（清库、提价、减少应收），别再开新的扩产；确需融资优先长贷',
          imp: '现金断裂会直接出局，这条优先级高于任何收益优化'
        };
      }
    },
    {
      id: 'idlecash', name: '现金与负债匹配', needs: ['cash', 'loan'],
      run: (c) => {
        const t = c.t, cash = c.raw.cash[t], loan = c.raw.loan[t];
        if (cash == null || loan == null || loan <= 0) return null;
        if (cash <= loan * 3) return null;
        const save = loan * 0.03;
        return {
          area: '财务', sev: '中', impact: save,
          title: '账上躺着现金，却还付短贷利息',
          ev: [
            '现金 <b>' + fmtShort(cash) + '</b> 千欧元，短期贷款 <b>' + fmtShort(loan) + '</b>',
            '短期贷款利率高于长期，属于白付的钱'
          ],
          act: '短贷是年末现金不足时系统自动借的，还不了；能做的是把年末现金做到最低要求之上，让它下回合不再产生',
          imp: '按 3% 利差估算，白付利息 ≈ <b>' + fmtShort(save) + '</b> 千欧元'
        };
      }
    },
    {
      id: 'interest', name: '利息负担', needs: ['rev'],
      run: (c) => {
        const t = c.t, rate = c.der.intRate[t], med = c.med('intRate');
        if (rate == null || med == null || rate <= med * 1.2) return null;
        const rev = c.raw.rev[t];
        return {
          area: '财务', sev: '中', impact: (rate - med) * rev,
          title: '利息吃掉利润',
          ev: [
            '利息占收入 <b>' + (rate * 100).toFixed(1) + '%</b>，全场中位 ' + (med * 100).toFixed(1) + '%',
            '利息合计 <b>' + fmtShort(c.raw.inte[t]) + '</b> 千欧元'
          ],
          act: '财务页：不要再增加长期负债（那栏填 0 或负数）；短贷会自动出现在现金不足的年份，靠现金缓冲避免。想真正压低利息，只能降负债总量',
          imp: '比中位多付的利息 ≈ <b>' + fmtShort((rate - med) * rev) + '</b> 千欧元'
        };
      }
    },
    {
      id: 'eff', name: '生产效率', needs: ['eff'],
      run: (c) => {
        const t = c.t, e = c.raw.eff[t], med = c.med('eff');
        if (e == null || med == null || e >= med * 0.95) return null;
        return {
          area: '生产', sev: '中', impact: 0,
          title: '每人产出低于中位',
          ev: [
            '生产效率 <b>' + fmt(e, 2) + '</b> 千单位/人，中位 ' + fmt(med, 2),
            '要么人工配多了，要么产品结构偏重'
          ],
          act: '生产页：按产品核算生产线人工，把低效产品线的人工削掉或换班；优先生产单位贡献高的型号',
          imp: ''
        };
      }
    },
    {
      id: 'leak', name: '利润去向', needs: ['opm', 'npm'],
      run: (c) => {
        const t = c.t, opm = c.raw.opm[t], npm = c.raw.npm[t];
        if (opm == null || npm == null || (opm - npm) <= 3) return null;
        const rev = c.raw.rev[t];
        return {
          area: '财务', sev: '中', impact: rev ? (opm - npm) / 100 * rev : 0,
          title: '经营利润被利息和税吃掉一半',
          ev: [
            '经营利润率 <b>' + opm.toFixed(1) + '%</b> → 净利润率 <b>' + npm.toFixed(1) + '%</b>',
            '中间被利息与税消耗 <b>' + (opm - npm).toFixed(1) + '</b> 个百分点'
          ],
          act: '财务页：降杠杆是唯一解；同时确认税率与利息结构没有可优化项',
          imp: rev ? '折算约 <b>' + fmtShort((opm - npm) / 100 * rev) + '</b> 千欧元/回合' : ''
        };
      }
    }
  ];

  function renderAction() {
    const d = ds();
    if (!d) return empty();
    const me = d.me || '';
    const D = diagData(d);
    if (!D.teams.includes(me) || !me) {
      $('#act-summary').innerHTML = '<div class="big">先在左侧选「我方小组」</div>';
      $('#act-list').innerHTML = '';
      $('#act-ok').innerHTML = '';
      return;
    }
    const c = {
      d: d, t: me, teams: D.teams, raw: D.raw, der: D.der,
      med: (k) => (D.raw[k] ? median(D.teams.map((x) => D.raw[k][x]).filter((v) => v != null)) : null)
    };
    // 派生指标的"中位"
    c.med = ((orig) => (k) => {
      if (D.der[k]) return median(D.teams.map((x) => D.der[k][x]).filter((v) => v != null));
      return orig(k);
    })(c.med);

    const found = [], ok = [];
    DIAG_RULES.forEach((r) => {
      const has = (r.needs || []).every((k) => D.raw[k] && D.raw[k][me] != null);
      if (!has) return;
      let f = null;
      try { f = r.run(c); } catch (e) { console.warn(r.id, e); }
      if (f && f.na) return;                                  // 不适用
      if (f) { f.id = r.id; found.push(f); } else { ok.push(r.name); }
    });

    const order = { '高': 0, '中': 1, '低': 2 };
    found.sort((a, b) => (order[a.sev] - order[b.sev]) || ((b.impact || 0) - (a.impact || 0)));

    /* 总结 */
    const top = found[0];
    const cum = D.raw.cum ? D.raw.cum[me] : null;
    $('#act-summary').innerHTML =
      '<div class="big">本回合 <b>' + found.length + '</b> 项可改' +
      (top ? '，最该先动：<b>' + top.title + '</b>' : '，经营上没有明显漏洞') + '</div>' +
      '<div class="meta">' + (cum != null ? '当前累计收益 ' + fmt(cum, 0) + ' 千欧元 · ' : '') +
      '按 Cesim 五个决策页（需求 / 生产 / 销售 / 物流 / 财务）归口 · 另有 ' + ok.length + ' 项已达标' +
      (ok.length ? '（' + ok.join('、') + '）' : '') + ' · 量级为粗估，仅供排序参考</div>';

    /* 卡片 */
    $('#act-list').innerHTML = found.map((f) => {
      const cls = f.sev === '高' ? 'high' : f.sev === '中' ? 'mid' : 'low';
      return '<div class="act-card ' + cls + '">' +
        '<div class="act-head"><span class="area">' + esc(f.area) + '</span>' +
        '<span class="sev">' + f.sev + '</span>' +
        '<h4>' + esc(f.title) + '</h4></div>' +
        '<ul class="ev">' + f.ev.filter(Boolean).map((x) => '<li>' + x + '</li>').join('') + '</ul>' +
        '<div class="do"><b>改哪里</b>' + f.act + '</div>' +
        (f.imp ? '<div class="imp"><b>量级</b>' + f.imp + '</div>' : '') +
        '</div>';
    }).join('') || '<div class="act-card low"><div class="act-head"><h4>这回合没有触发任何规则</h4></div><ul class="ev"><li>要么经营确实健康，要么这个回合缺少诊断所需的指标（市场/生产/物流页只在 Excel 里）</li></ul></div>';

    /* 已达标 */
    const okBox = $('#act-ok');
    if (okBox) {
      okBox.innerHTML = ok.length
        ? ok.map((x) => '<span>✓ ' + esc(x) + '</span>').join('')
        : '<span class="none">本回合数据不足以判定其余环节</span>';
    }

    /* 判据清单 */
    renderSnowTable(d);

    /* 对手画像（每轮自动算） */
    renderOpponents(d);
  }

  /* =========================================================
     对手画像：每轮自动把 11 个对手的打法、弹药、下一步意图算出来
     ========================================================= */

  function buildProfiles(d) {
    const me = d.me;
    const D = diagData(d);
    const teams = d.teams.filter((t) => t !== me);
    const all = d.teams;
    const med = (k) => (D.raw[k] ? median(all.map((t) => D.raw[k][t]).filter((v) => v != null)) : null);
    const medD = (k) => (D.der[k] ? median(all.map((t) => D.der[k][t]).filter((v) => v != null)) : null);
    const get = (k, t) => (D.raw[k] && D.raw[k][t] != null ? D.raw[k][t] : null);

    const cumSorted = D.raw.cum ? all.filter((t) => D.raw.cum[t] != null).sort((a, b) => D.raw.cum[b] - D.raw.cum[a]) : [];
    const rankOfTeam = (t) => cumSorted.indexOf(t) + 1;

    const pct = (vals, v) => {
      const arr = all.map((t) => vals[t]).filter((x) => x != null);
      if (arr.length < 2 || v == null) return 0.5;
      const below = arr.filter((x) => x < v).length;
      return below / (arr.length - 1);
    };

    const m = {
      share: med('share'), ad: med('ad'), care: med('care'), gm: med('gm'), npm: med('npm'),
      cash: med('cash'), loan: med('loan'), unmet: med('unmet'), cap: med('cap'),
      depRate: medD('depRate'), invRate: medD('invRate'), priceRank: medD('priceRank')
    };

    return teams.map((t) => {
      const priceRank = D.der.priceRank[t];
      const share = get('share', t);
      const gm = get('gm', t), npm = get('npm', t);
      const ad = get('ad', t), care = get('care', t);
      const cash = get('cash', t), loan = get('loan', t), netCash = get('netCash', t);
      const unmet = get('unmet', t) || 0, invRate = D.der.invRate[t] || 0;
      const cap = get('cap', t), util = D.der.util[t], depRate = D.der.depRate[t];
      const cum = get('cum', t);

      /* --- 打法标签 --- */
      const tags = [];
      const cheap = priceRank != null && priceRank <= 4;
      const dear = priceRank != null && priceRank >= 8;
      if (cheap && share != null && share >= (m.share || 0)) tags.push(['低价冲量', 'atk']);
      else if (cheap) tags.push(['低价没换来份额', 'atk']);
      if (dear && gm != null && gm >= (m.gm || 0)) tags.push(['高价保利', 'mkt']);
      if (ad != null && ad > (m.ad || 0) * 1.08) tags.push(['砸广告', 'mkt']);
      if (care != null && care > (m.care || 0) * 1.1) tags.push(['重服务', 'mkt']);
      if (cap != null && m.cap && cap > m.cap * 1.3) tags.push(['重资产', 'cap']);
      if (depRate != null && m.depRate && depRate > m.depRate * 1.15) tags.push(['还在扩产', 'cap']);
      if ((loan || 0) > (m.loan || 0) * 2 || (netCash != null && netCash < 0)) tags.push(['高杠杆', 'risk']);
      if (cash != null && m.cash && cash > m.cash * 1.4) tags.push(['现金充裕', 'risk']);
      const short = unmet > 5 && unmet > (m.unmet || 0) + 1;
      if (short && util != null && util >= 0.97) tags.push(['缺货', 'cap']);
      if (invRate > 0.08) tags.push(['压库存', 'risk']);
      if (!tags.length) tags.push(['跟随大盘', '']);

      /* --- 下一步预判 --- */
      let predict = '维持现有打法';
      if (npm != null && npm < 0 && cash != null && m.cash && cash < m.cash * 0.45) predict = '亏钱且现金见底 → 下轮多半减产或融资';
      else if (npm != null && npm < 0 && invRate > 0.08) predict = '亏损 + 压货 → 下轮可能降价清库，盯紧其价格';
      else if (netCash != null && netCash < 0 && util != null && util >= 0.95) predict = '高杠杆满产 → 短期不会收手';
      else if (short) predict = '供不应求 → 下轮可能扩产或提价';
      else if (share != null && m.share && share < m.share && ad != null && m.ad && ad > m.ad) predict = '份额落后但在加投 → 下轮继续抢量';
      else if (dear) predict = '守高价 → 拼的是毛利不是份额';
      else if (cheap) predict = '压着价格打 → 下轮大概率继续降价';

      /* --- 威胁度 --- */
      const score = Math.round(
        pct(D.raw.cum || {}, cum) * 40 +
        pct(D.raw.share || {}, share) * 25 +
        pct(D.raw.cap || {}, cap) * 15 +
        ((netCash != null && netCash >= 0) ? 10 : 0) +
        (cheap ? 10 : 0)
      );
      const lvl = score >= 70 ? '高' : score >= 45 ? '中' : '低';
      const why = '份额 ' + (share == null ? '—' : share.toFixed(1) + '%') +
        ' · 现金 ' + fmtShort(cash) +
        ' · 价格位次 ' + (priceRank == null ? '—' : priceRank.toFixed(1)) + '/' + all.length + '（1＝最便宜）';

      return {
        team: t, tags: tags, priceRank: priceRank, share: share, gm: gm, npm: npm,
        cash: cash, loan: loan, netCash: netCash, cap: cap, util: util, unmet: unmet,
        cum: cum, rank: rankOfTeam(t) || null, predict: predict, threat: lvl, score: score, why: why
      };
    }).sort((a, b) => b.score - a.score);
  }

  const OPPO_SYSTEM = [
    '你是 CESIM 商赛中「{ME}」队的对手分析员。',
    '任务：基于给定的事实，用最短的话说清"对手整体在干什么、谁最危险、我们下轮该防什么"。',
    '硬规则：',
    '1. 只能用材料里的数字，不许编；没有的就不说。',
    '2. 每条都要指名道姓（哪个队）+ 一个数字。',
    '3. 只输出 JSON：{"headline":"一句话总览（≤40字）","bullets":["3到4条，每条≤45字"],"watch":"最该盯的队名"}',
    '4. 不要 markdown，不要解释。'
  ].join('\n');

  function profilesPrompt(d, P) {
    const slim = P.map((p) => ({
      队: p.team, 打法: p.tags.map((x) => x[0]).join('/'),
      价格位次: p.priceRank == null ? null : +p.priceRank.toFixed(1),
      份额: p.share == null ? null : +p.share.toFixed(1),
      净利率: p.npm == null ? null : +p.npm.toFixed(1),
      现金: p.cash == null ? null : Math.round(p.cash),
      短贷: p.loan == null ? null : Math.round(p.loan),
      产能利用率: p.util == null ? null : +(p.util * 100).toFixed(0),
      预判: p.predict, 威胁: p.threat
    }));
    return [
      '【本回合】' + d.round + '，共 ' + d.teams.length + ' 队，我方「' + d.me + '」。',
      '【对手事实】',
      JSON.stringify(slim, null, 1),
      '',
      '【输出】{"headline":"...","bullets":["...","..."],"watch":"队名"}'
    ].join('\n');
  }

  function localOppo(d, P) {
    const n = P.length;
    const cheap = P.filter((p) => p.priceRank != null && p.priceRank <= 4).length;
    const expand = P.filter((p) => p.tags.some((x) => x[0] === '还在扩产')).length;
    const lever = P.filter((p) => p.tags.some((x) => x[0] === '高杠杆')).length;
    const top = P.slice(0, 3);
    const headline = n + ' 个对手里，' + cheap + ' 队在压价、' + expand + ' 队还在扩产、' + lever + ' 队高杠杆；威胁最大的是 ' + top[0].team + '。';
    const bullets = top.map((p) =>
      p.team + '：' + p.tags.map((x) => x[0]).join('、') + '；' + p.predict + '（' + p.why + '）');
    const risk = P.filter((p) => p.tags.some((x) => x[0] === '亏损+压货' || x[0] === '压库存'));
    if (risk.length) bullets.push('注意 ' + risk.slice(0, 2).map((p) => p.team).join('、') + ' 有清库动机，可能带崩价格。');
    return { headline: headline, bullets: bullets, watch: top[0].team, _local: true };
  }

  function renderOpponents(d) {
    const me = d.me || '';
    const table = $('#oppo-table');
    if (!table) return;
    if (!me || d.teams.length < 3) {
      $('#oppo-head').innerHTML = '<div class="ph">先在左侧选「我方小组」，再看对手画像。</div>';
      table.innerHTML = '';
      return;
    }
    const P = buildProfiles(d);
    const j = entryOf(d, true);
    const ai = j && j.oppo;

    /* 顶部叙述 */
    const box = $('#oppo-head');
    if (ai && ai.headline) {
      box.innerHTML = '<div class="hl">' + esc(ai.headline) + '</div><ul>' +
        (ai.bullets || []).map((b) => '<li>' + esc(b) + '</li>').join('') + '</ul>' +
        '<div class="from">' + (ai.local ? '内置规则' : '模型') + '生成 · ' +
        new Date(ai.at).toLocaleString('zh-CN', { hour12: false }) + ' · AI 写动向可重写</div>';
    } else {
      const lo = localOppo(d, P);
      box.innerHTML = '<div class="hl">' + esc(lo.headline) + '</div><ul>' +
        lo.bullets.map((b) => '<li>' + esc(b) + '</li>').join('') + '</ul>' +
        '<div class="from">内置规则自动生成 · 点右上「AI 写动向」可让模型改写</div>';
    }
    $('#oppo-sub').textContent = d.round + ' · ' + P.length + ' 队';

    /* 表 */
    table.innerHTML = '<table class="dt"><thead><tr>' +
      '<th>队伍</th><th>打法</th><th title="1＝最便宜，12＝最贵">价格位次</th><th>份额</th><th>净利率</th><th>现金</th><th>短贷</th><th>预判下一步</th><th>威胁</th>' +
      '</tr></thead><tbody>' +
      P.map((p) => '<tr>' +
        '<td>' + esc(p.team) + (p.rank ? ' <span class="pill">#' + p.rank + '</span>' : '') + '</td>' +
        '<td class="tl">' + p.tags.map((x) => '<span class="tag2 ' + x[1] + '">' + esc(x[0]) + '</span>').join('') + '</td>' +
        '<td>' + (p.priceRank == null ? '—' : p.priceRank.toFixed(1)) + '</td>' +
        '<td>' + (p.share == null ? '—' : p.share.toFixed(1) + '%') + '</td>' +
        '<td>' + (p.npm == null ? '—' : p.npm.toFixed(1) + '%') + '</td>' +
        '<td>' + fmtShort(p.cash) + '</td>' +
        '<td>' + ((p.loan || 0) ? fmtShort(p.loan) : '—') + '</td>' +
        '<td class="tl">' + esc(p.predict) + '</td>' +
        '<td class="thr ' + (p.threat === '高' ? 'h' : p.threat === '中' ? 'm' : 'l') + '">' + p.threat + '</td>' +
        '</tr>').join('') + '</tbody></table>';

    /* AI 按钮 */
    const btn = $('#oppo-ai');
    if (btn && !btn.dataset.ready) {
      btn.dataset.ready = '1';
      btn.addEventListener('click', async () => {
        const cur = ds();
        if (!cur) return;
        const jj = entryOf(cur, true);
        const PP = buildProfiles(cur);
        const p = AI_PROVIDERS[AICFG.provider] || AI_PROVIDERS.deepseek;
        const url = AICFG.url || p.url;
        const key = (AICFG.key || '').trim();
        if (!key) {
          const lo = localOppo(cur, PP);
          jj.oppo = { headline: lo.headline, bullets: lo.bullets, watch: lo.watch, at: new Date().toISOString(), local: true };
          saveJournal();
          renderOpponents(cur);
          return;
        }
        btn.disabled = true; btn.textContent = '生成中…';
        try {
          const res = await callAI({ url: url, model: AICFG.model, key: key },
            OPPO_SYSTEM.replace('{ME}', cur.me), profilesPrompt(cur, PP));
          jj.oppo = {
            headline: res.headline || '', bullets: Array.isArray(res.bullets) ? res.bullets.slice(0, 5) : [],
            watch: res.watch || '', at: new Date().toISOString(), local: false
          };
          saveJournal();
        } catch (e) {
          jj.oppo = { headline: '生成失败：' + (e.message || e), bullets: [], at: new Date().toISOString(), local: true };
          saveJournal();
        }
        btn.disabled = false; btn.textContent = 'AI 写动向';
        renderOpponents(ds());
      });
    }
  }

  /* ---------------- 产销存：生产 → 销售 → 库存 ---------------- */
  function flowData(d) {
    const me = d.me;
    const teams = d.teams;
    const byProd = {};            // 产品 → {begin, made, end, unmet}
    d.metrics.forEach((m) => {
      const grp = m.group || '';
      if (/物流报告/.test(grp)) {
        const sec = m.section || '';
        const mm = sec.match(/^(.+?)\s*-\s*(.+?),\s*千单位$/);
        if (mm) {
          const prod = mm[1].trim();
          const f = byProd[prod] || (byProd[prod] = { begin: 0, made: 0, end: 0, unmet: 0 });
          const v = m.values[me] || 0;
          if (m.label === '期初库存') f.begin += v;
          else if (m.label === '来自于生产') f.made += v;
          else if (m.label === '期末库存') f.end += v;
        } else if (/未满足需求/.test(sec)) {
          const prod = (m.section || '').replace(/^未满足需求, 千单位\s*\/\s*/, '').trim();
          const f = byProd[prod] || (byProd[prod] = { begin: 0, made: 0, end: 0, unmet: 0 });
          f.unmet += m.values[me] || 0;
        }
      }
    });
    // 销售（按产品）
    const salesByProd = {};
    d.metrics.forEach((m) => {
      if (!/市场报告/.test(m.group || '')) return;
      if (!/销售, 千单位/.test(m.section || '')) return;
      if (/总计|总销售/.test(m.label)) return;
      const prod = (m.section || '').replace(/^销售, 千单位\s*\/\s*/, '').trim();
      salesByProd[prod] = salesByProd[prod] || {};
      salesByProd[prod][m.label] = m.values;
    });
    const prods = Object.keys(byProd);
    const rows = prods.map((p) => {
      const f = byProd[p];
      const sv = salesByProd[p] || {};
      const sales = Object.values(sv).reduce((s, v) => s + ((v && v[me]) || 0), 0);
      const avail = f.begin + f.made;
      const bulk = Math.max(0, avail - sales - f.end);     // 反推大客户订单/其他出库
      return { prod: p, begin: f.begin, made: f.made, avail: avail, sales: sales, bulk: bulk, end: f.end, unmet: f.unmet };
    });
    return rows;
  }

  function renderFlow(d) {
    const box = $('#flow-table');
    const tbox = $('#flow-teams');
    if (!box) return;
    const rows = flowData(d);
    if (!rows.length) { box.innerHTML = '<div class="empty"><b>缺物流报告数据</b></div>'; if (tbox) tbox.innerHTML = ''; return; }
    const n = (v) => (v == null ? '—' : fmt(v, 1));
    const tot = rows.reduce((a, r) => ({
      begin: a.begin + r.begin, made: a.made + r.made, avail: a.avail + r.avail,
      sales: a.sales + r.sales, bulk: a.bulk + r.bulk, end: a.end + r.end, unmet: a.unmet + r.unmet
    }), { begin: 0, made: 0, avail: 0, sales: 0, bulk: 0, end: 0, unmet: 0 });

    const line = (label, get, cls) =>
      '<tr' + (cls ? ' class="' + cls + '"' : '') + '><td>' + label + '</td>' +
      rows.map((r) => '<td>' + n(get(r)) + '</td>').join('') + '<td><b>' + n(get(tot)) + '</b></td></tr>';

    const invRate = (r) => (r.made ? (r.end / r.made * 100) : null);
    let html = '<table class="dt flow"><thead><tr><th>项目</th>' +
      rows.map((r) => '<th>' + esc(r.prod) + '</th>').join('') + '<th>合计</th></tr></thead><tbody>';
    html += line('期初库存', (r) => r.begin, '');
    html += line('＋ 生产', (r) => r.made, '');
    html += line('＝ 可供', (r) => r.avail, 'sum');
    html += line('− 销售', (r) => r.sales, '');
    html += line('− 大客户订单', (r) => r.bulk, '');
    html += line('＝ 期末库存', (r) => r.end, 'sum');
    html += line('未满足需求（缺货）', (r) => r.unmet, '');
    html += '<tr><td>库存占产量 %</td>' + rows.map((r) => '<td>' + (invRate(r) == null ? '—' : invRate(r).toFixed(1) + '%') + '</td>').join('') +
      '<td><b>' + (tot.made ? (tot.end / tot.made * 100).toFixed(1) + '%' : '—') + '</b></td></tr>';
    html += '<tr><td>配平校验</td>' + rows.map((r) => {
      const diff = r.begin + r.made - r.sales - r.bulk - r.end;
      return '<td>' + (Math.abs(diff) < 0.05 ? '✓' : diff.toFixed(2)) + '</td>';
    }).join('') + '<td><b>✓</b></td></tr>';
    html += '</tbody></table>' +
      '<p class="uc-note">数据来源：物流报告（期初库存 / 来自于生产 / 期末库存 / 未满足需求）＋ 市场报告（销售，按产品加总）。' +
      '「大客户订单」是反推项 = 期初 + 生产 − 销售 − 期末，把跨厂调拨的重复计数消掉。<b>产销存只在物流报告里对得上，别用市场报告的销售去减生产报告的量</b>。</p>';
    box.innerHTML = html;

    /* 全场产销存对比 */
    if (!tbox) return;
    const teams = d.teams;
    const per = {};
    teams.forEach((t) => { per[t] = { begin: 0, made: 0, end: 0, unmet: 0, sales: 0 }; });
    d.metrics.forEach((m) => {
      const grp = m.group || '';
      if (/物流报告/.test(grp)) {
        const sec = m.section || '';
        const mm = sec.match(/^(.+?)\s*-\s*(.+?),\s*千单位$/);
        if (mm) {
          teams.forEach((t) => {
            const v = m.values[t] || 0;
            if (m.label === '期初库存') per[t].begin += v;
            else if (m.label === '来自于生产') per[t].made += v;
            else if (m.label === '期末库存') per[t].end += v;
          });
        } else if (/未满足需求/.test(sec)) {
          teams.forEach((t) => { per[t].unmet += m.values[t] || 0; });
        }
      }
      if (/市场报告/.test(grp) && /销售, 千单位/.test(m.section || '') && !/总计|总销售/.test(m.label)) {
        teams.forEach((t) => { per[t].sales += m.values[t] || 0; });
      }
    });
    const sorted = teams.slice().sort((a, b) => per[b].made - per[a].made);
    tbox.innerHTML = '<table class="dt"><thead><tr><th>队伍</th><th>期初库存</th><th>生产</th><th>销售</th><th>期末库存</th><th>库存/产量</th><th>缺货</th></tr></thead><tbody>' +
      sorted.map((t) => {
        const p = per[t];
        const rate = p.made ? (p.end / p.made * 100) : null;
        return '<tr' + (t === d.me ? ' class="me"' : '') + '><td>' + esc(t) + '</td><td>' + n(p.begin) + '</td><td>' + n(p.made) + '</td><td>' + n(p.sales) + '</td><td>' + n(p.end) + '</td><td>' + (rate == null ? '—' : rate.toFixed(1) + '%') + '</td><td>' + n(p.unmet) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  /* ---------------- 需求弹性（跨回合） ---------------- */
  /** 从单个回合里取 我方 每个 产品@市场 的价格与需求 */
  function priceDemandOf(set, team) {
    const out = {};
    const priceM = set.metrics.filter((m) => /每单位价格/.test((m.group || '') + ' ' + (m.section || '')));
    const demM = set.metrics.filter((m) => /需求, 千单位/.test((m.group || '') + ' ' + (m.section || '')));
    priceM.forEach((m) => {
      const prod = (m.section || '').split('/').pop().trim();
      const mkt = (m.label || '').split(',')[0].trim();
      const v = m.values[team];
      if (v == null) return;
      const k = prod + '@' + mkt;
      out[k] = out[k] || {};
      out[k].price = v;
      out[k].cur = /美元/.test(m.label) ? 'USD' : 'EUR';
    });
    demM.forEach((m) => {
      const prod = (m.section || '').replace(/^需求, 千单位\s*\/\s*/, '').trim();
      const mkt = (m.label || '').trim();
      const v = m.values[team];
      if (v == null) return;
      const k = prod + '@' + mkt;
      out[k] = out[k] || {};
      out[k].demand = v;
    });
    return out;
  }

  function elasticityData(team) {
    const sets = orderedSets();
    const usable = [];
    sets.forEach((s) => {
      const m = priceDemandOf(s, team);
      if (Object.keys(m).length) usable.push({ round: s.round, map: m });
    });
    if (usable.length < 2) return { rounds: usable.length, cells: [] };

    const keys = new Set();
    usable.forEach((u) => Object.keys(u.map).forEach((k) => keys.add(k)));
    const cells = [];
    keys.forEach((k) => {
      const pts = [];
      usable.forEach((u) => {
        const c = u.map[k];
        if (!c || c.price == null || c.demand == null) return;
        if (c.price <= 0 || c.demand <= 0) return;
        pts.push({ round: u.round, price: c.price, demand: c.demand, cur: c.cur || 'EUR' });
      });
      if (pts.length < 2) return;
      // 连续两两求点弹性，取平均
      const es = [];
      const pairs = [];
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const dlnp = Math.log(b.price) - Math.log(a.price);
        const dlnq = Math.log(b.demand) - Math.log(a.demand);
        if (Math.abs(dlnp) < 1e-4) continue;      // 价格没动，算不出来
        const e = dlnq / dlnp;
        es.push(e);
        pairs.push({ a: a, b: b, e: e, dp: (b.price / a.price - 1) * 100, dq: (b.demand / a.demand - 1) * 100 });
      }
      if (!es.length) return;
      const e = es.reduce((x, y) => x + y, 0) / es.length;
      const last = pairs[pairs.length - 1];
      cells.push({
        key: k, prod: k.split('@')[0], mkt: k.split('@')[1],
        first: pts[0], last: last.b, e: e, pairs: pairs, n: es.length
      });
    });
    cells.sort((a, b) => a.e - b.e);
    return { rounds: usable.length, cells: cells, all: usable };
  }

  /** 小工具：解线性方程组 Ax=b（高斯消元） */
  function solveLinear(A, b) {
    const n = b.length;
    const M = A.map((row, i) => row.concat([b[i]]));
    for (let i = 0; i < n; i++) {
      let piv = i;
      for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
      const tmp = M[i]; M[i] = M[piv]; M[piv] = tmp;
      const d = M[i][i];
      if (Math.abs(d) < 1e-12) return null;
      for (let j = i; j <= n; j++) M[i][j] /= d;
      for (let r = 0; r < n; r++) {
        if (r === i) continue;
        const f = M[r][i];
        for (let j = i; j <= n; j++) M[r][j] -= f * M[i][j];
      }
    }
    return M.map((r) => r[n]);
  }

  /** 单回合横截面回归（12 队 × 6 格）：ln Q = β1 ln(相对价格) + β2 ln(相对广告) + β3 ln(相对质量) + β4 ln(相对关怀) + 格固定效应 */
  function elasticityRegression(d) {
    const teams = d.teams;
    const cells = {};
    d.metrics.forEach((m) => {
      if (!/市场报告/.test(m.group || '')) return;          // 物流报告的“未满足需求”也含“需求, 千单位”，必须排除
      const p = (m.group || '') + ' ' + (m.section || '') + ' ' + m.label;
      if (/每单位价格/.test(p)) {
        const prod = (m.section || '').split('/').pop().trim();
        const mkt = (m.label || '').split(',')[0].trim();
        (cells[prod + '@' + mkt] = cells[prod + '@' + mkt] || {}).price = m.values;
      } else if (/需求, 千单位/.test(p)) {
        const prod = (m.section || '').replace(/^需求, 千单位\s*\/\s*/, '').trim();
        const mkt = (m.label || '').trim();
        (cells[prod + '@' + mkt] = cells[prod + '@' + mkt] || {}).demand = m.values;
      }
    });
    const ad = seriesFrom(d, { labels: ['广告'], scope: 'all', g: '概要' });
    const care = seriesFrom(d, { labels: ['客户关怀'], scope: 'all', g: '概要' });
    const qual = seriesFrom(d, { labels: ['质量管理'], scope: 'all', g: '概要' });
    if (!ad || !care || !qual) return null;
    const meanT = (obj, t) => {
      const arr = teams.map((x) => obj[x]).filter((v) => v != null && v > 0);
      return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
    };
    const adMean = meanT(ad), careMean = meanT(care), qualMean = meanT(qual);

    const rows = [];
    Object.keys(cells).forEach((k) => {
      const c = cells[k];
      if (!c.price || !c.demand) return;
      const ps = teams.map((t) => c.price[t]).filter((v) => v != null && v > 0);
      if (ps.length < 3) return;
      const pMean = ps.reduce((a, b) => a + b, 0) / ps.length;
      teams.forEach((t) => {
        const pr = c.price[t], dm = c.demand[t];
        if (pr == null || dm == null || pr <= 0 || dm <= 0) return;
        rows.push({
          cell: k,
          y: Math.log(dm),
          xp: Math.log(pr / pMean),
          xa: Math.log(ad[t] / adMean),
          xq: Math.log(qual[t] / qualMean),
          xc: Math.log(care[t] / careMean)
        });
      });
    });
    if (rows.length < 12) return null;

    /* 格内去均值（等价于格固定效应） */
    const groups = {};
    rows.forEach((r) => { (groups[r.cell] = groups[r.cell] || []).push(r); });
    Object.values(groups).forEach((g) => {
      ['y', 'xp', 'xa', 'xq', 'xc'].forEach((v) => {
        const m = g.reduce((a, x) => a + x[v], 0) / g.length;
        g.forEach((x) => { x[v + '_d'] = x[v] - m; });
      });
    });

    const ols = (vars) => {
      const X = rows.map((r) => vars.map((v) => r[v + '_d']));
      const y = rows.map((r) => r.y_d);
      const k = vars.length;
      const XtX = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => X.reduce((s, row) => s + row[i] * row[j], 0)));
      const Xty = Array.from({ length: k }, (_, i) => X.reduce((s, row, idx) => s + row[i] * y[idx], 0));
      const beta = solveLinear(XtX, Xty);
      if (!beta) return null;
      let sse = 0, sst = 0;
      const ym = y.reduce((a, b) => a + b, 0) / y.length;
      y.forEach((yi, idx) => {
        const pred = beta.reduce((s, b, i) => s + b * X[idx][i], 0);
        sse += (yi - pred) ** 2;
        sst += (yi - ym) ** 2;
      });
      return { beta: beta, r2: sst ? 1 - sse / sst : null, n: rows.length };
    };

    const full = ols(['xp', 'xa', 'xq', 'xc']);
    const priceOnly = ols(['xp']);
    if (!full) return null;
    return {
      n: rows.length, cells: Object.keys(groups).length,
      beta: full.beta, r2: full.r2,
      priceOnly: priceOnly ? priceOnly.beta[0] : null,
      priceOnlyR2: priceOnly ? priceOnly.r2 : null,
      names: ['相对价格', '相对广告', '相对质量', '相对关怀']
    };
  }

  function renderElasticity(d) {
    const box = $('#elas-table');
    if (!box) return;
    const me = d.me || '';
    const E = elasticityData(me);
    const R = elasticityRegression(d);
    const sub = $('#elas-sub');

    const judge = (e) =>
      e > 0 ? '异常（多半是别的因素）' :
        e <= -1 ? '敏感：降价能增收' :
          e < -0.2 ? '偏敏感' : '不敏感：可提价';

    let html = '';

    /* ① 简单点弹性（跨回合） */
    html += '<div class="uc-h">① 跨回合点弹性 · 未控制其他变量</div>';
    if (E.rounds < 2) {
      html += '<p class="uc-note">需要 ≥2 个含「市场报告」的回合。当前 ' + E.rounds +
        ' 个。等下一份 Excel 拖进来才会算。</p>';
    } else if (!E.cells.length) {
      html += '<p class="uc-note">两回合价格没变过，测不出弹性。</p>';
    } else {
      html += '<table class="dt"><thead><tr>' +
        '<th>产品 · 市场</th><th>回合</th><th>价格</th><th>需求</th><th>Δ价%</th><th>Δ需求%</th><th>弹性 E</th><th>判读</th>' +
        '</tr></thead><tbody>';
      E.cells.forEach((c) => {
        const p = c.pairs[c.pairs.length - 1];
        html += '<tr>' +
          '<td>' + esc(c.prod) + ' · ' + esc(c.mkt) + '</td>' +
          '<td>' + esc(p.a.round) + ' → ' + esc(p.b.round) + '</td>' +
          '<td>' + fmt(p.a.price, 0) + ' → ' + fmt(p.b.price, 0) + '</td>' +
          '<td>' + fmt(p.a.demand, 1) + ' → ' + fmt(p.b.demand, 1) + '</td>' +
          '<td>' + (p.dp >= 0 ? '+' : '') + p.dp.toFixed(1) + '%</td>' +
          '<td>' + (p.dq >= 0 ? '+' : '') + p.dq.toFixed(1) + '%</td>' +
          '<td><b>' + c.e.toFixed(2) + '</b></td>' +
          '<td>' + judge(c.e) + '</td>' +
          '</tr>';
      });
      html += '</tbody></table>' +
        '<p class="uc-note"><b>别把它当因果</b>：两个回合之间广告、质量、客户关怀、对手价格、市场规模都变了，' +
        'E 里混着这些影响，只能当“发生了什么”，不能当“价格单独造成了什么”。看下面的控制变量版。</p>';
    }

    /* ② 控制变量后的弹性（横截面回归） */
    html += '<div class="uc-h" style="margin-top:14px">② 控制变量后的弹性 · 单回合横截面回归（12 队 × 6 格）</div>';
    if (!R) {
      html += '<p class="uc-note">数据不足，无法做回归（需要 12 队的市场价格 / 需求 / 广告 / 质量 / 关怀）。</p>';
    } else {
      html += '<table class="dt"><thead><tr><th>变量（均取对数、相对市场均值）</th><th>系数</th><th>解读</th></tr></thead><tbody>';
      const interp = [
        '价格涨 1% → 需求变 ' + R.beta[0].toFixed(2) + '%（这是控制过广告/质量/关怀后的价格弹性）',
        '广告涨 1% → 需求变 ' + R.beta[1].toFixed(2) + '%',
        '质量涨 1% → 需求变 ' + R.beta[2].toFixed(2) + '%',
        '客户关怀涨 1% → 需求变 ' + R.beta[3].toFixed(2) + '%'
      ];
      R.names.forEach((nm, i) => {
        html += '<tr><td>' + esc(nm) + '</td><td><b>' + R.beta[i].toFixed(3) + '</b></td><td>' + interp[i] + '</td></tr>';
      });
      html += '</tbody></table>';
      html += '<p class="uc-note">模型：<b>ln(需求) = β₁ ln(价格/格内均值) + β₂ ln(广告/均值) + β₃ ln(质量/均值) + β₄ ln(关怀/均值) + 格固定效应</b>，' +
        '每格内去均值，<b>n = ' + R.n + '</b>，R² = <b>' + R.r2.toFixed(3) + '</b>。' +
        (R.priceOnly != null ? ' 只放价格时 β = <b>' + R.priceOnly.toFixed(2) + '</b>（R² ' + R.priceOnlyR2.toFixed(2) + '）。' : '') +
        '</p>' +
        '<p class="uc-note"><b>还是有限制的</b>：① 广告/质量/关怀是公司级总数，平台不给分市场明细，所以它们按“全公司相对水平”进模型；' +
        '② 只有一个回合，无法控“回合效应”；③ 需求可能受未观测因素（对手动作、市场增长）影响，系数是相关不是严格因果。' +
        '想看更稳的，需要 2 回合以上做面板回归。</p>';
    }

    if (sub) sub.textContent = '① 点弹性看“发生了什么”；② 回归看“控制其他变量后的价格效应”';

    box.innerHTML = html;
  }

  /* ---------------- 国别 × 产品 盈利表 ---------------- */
  const GEO_VAR_ITEMS = ['原材料购买', '生产人员成本', '运输', '库存改变'];

  function geoProfitData(d) {
    const me = d.me;
    const P = pnlCtx(d);
    if (!P) return null;

    const priceOf = {}, volOf = {};
    d.metrics.forEach((m) => {
      const p = (m.group || '') + ' ' + (m.section || '');
      if (/每单位价格/.test(p)) {
        const prod = (m.section || '').split('/').pop().trim();
        const mkt = (m.label || '').split(',')[0].trim();
        priceOf[prod + '@' + mkt] = { values: m.values, cur: /美元/.test(m.label) ? 'USD' : 'EUR' };
      } else if (/销售, 千单位/.test(p) && !/总计|总销售/.test(m.label)) {
        const prod = (m.section || '').replace(/^销售, 千单位\s*\/\s*/, '').trim();
        volOf[prod + '@' + m.label] = m.values;
      }
    });
    const keys = Object.keys(priceOf).filter((k) => volOf[k]);
    if (!keys.length) return null;

    /* 汇率：用所有队的「净销售额 = Σ量×价」反推 USD→EUR，取中位数 */
    const fxs = [];
    d.teams.forEach((t) => {
      let eur = 0, usd = 0;
      keys.forEach((k) => {
        const pr = priceOf[k], vl = volOf[k];
        if (pr.values[t] == null || vl[t] == null) return;
        const amt = pr.values[t] * vl[t];
        if (pr.cur === 'USD') usd += amt; else eur += amt;
      });
      const net = P.get('净销售额', t);
      if (usd > 0 && net != null) fxs.push((net - eur) / usd);
    });
    fxs.sort((a, b) => a - b);
    const fx = fxs.length ? fxs[Math.floor(fxs.length / 2)] : 1;   // USD → EUR

    const prods = [...new Set(keys.map((k) => k.split('@')[0]))];
    const markets = [...new Set(keys.map((k) => k.split('@')[1]))];

    /* 分产品变动成本（损益表口径，同产品下的几行相加） */
    const varByProd = {};
    prods.forEach((prod) => {
      let s = 0;
      d.metrics.forEach((m) => {
        if (m.group !== P.group) return;
        if ((m.section || '').indexOf(prod) < 0) return;
        if (GEO_VAR_ITEMS.indexOf(m.label) < 0) return;
        if (m.values[me] == null) return;
        s += m.values[me];
      });
      varByProd[prod] = s;
    });
    const volByProd = {};
    prods.forEach((prod) => {
      volByProd[prod] = markets.reduce((s, mkt) => s + ((volOf[prod + '@' + mkt] || {})[me] || 0), 0);
    });

    /* 期间费用（营销 + 杂费 + 折旧）按收入分摊 */
    const mk = P.get('营销和销售成本总和', me) || 0;
    const misc = P.get('杂费成本总和', me) || 0;
    const dep = (P.get('厂房', me) || 0) + (P.get('机器', me) || 0);
    const period = mk + misc + dep;

    const cells = keys.map((k) => {
      const [prod, mkt] = k.split('@');
      const pr = priceOf[k].values[me];
      const vl = volOf[k][me] || 0;
      const cur = priceOf[k].cur;
      const revUsd = cur === 'USD' ? vl * pr : 0;
      const rev = cur === 'USD' ? revUsd * fx : vl * pr;
      const vc = volByProd[prod] ? (varByProd[prod] * vl / volByProd[prod]) : 0;
      return {
        prod: prod, mkt: mkt, cur: cur, price: pr, vol: vl,
        rev: rev, vc: vc, gross: rev - vc,
        unitCost: vl ? vc / vl : null
      };
    });

    const sumRev = cells.reduce((s, c) => s + c.rev, 0);
    cells.forEach((c) => {
      c.alloc = sumRev ? period * c.rev / sumRev : 0;
      c.profit = c.gross - c.alloc;
    });

    const net = P.get('净销售额', me);
    const residual = net != null ? net - sumRev : null;
    return {
      cells: cells, prods: prods, markets: markets, fx: fx,
      sumRev: sumRev, net: net, residual: residual, period: period,
      varByProd: varByProd, volByProd: volByProd
    };
  }

  function renderGeoProfit(d) {
    const box = $('#geo-profit');
    if (!box) return;
    const G = geoProfitData(d);
    if (!G) { box.innerHTML = '<div class="empty"><b>缺市场报告数据</b></div>'; return; }
    const n0 = (v) => (v == null ? '—' : fmt(v, 0));
    const n1 = (v) => (v == null ? '—' : fmt(v, 1));
    const n2 = (v) => (v == null ? '—' : fmt(v, 2));
    const sub = $('#geo-sub');
    if (sub) sub.textContent = '汇率 1 EUR = ' + (G.fx ? (1 / G.fx).toFixed(3) : '—') + ' USD（由 12 队净销售额反推）· 变动成本按产品分摊、期间费用按收入分摊';

    const rowHtml = (c, label, indent) =>
      '<tr>' +
      '<td style="padding-left:' + (indent ? '26px' : '10px') + '">' + esc(label) + '</td>' +
      '<td>' + n1(c.vol) + '</td>' +
      '<td>' + n1(c.price) + ' ' + (c.cur === 'USD' ? '$' : '€') + '</td>' +
      '<td>' + n0(c.rev) + '</td>' +
      '<td>' + n0(c.vc) + '</td>' +
      '<td><b>' + n0(c.gross) + '</b></td>' +
      '<td>' + (c.rev ? (c.gross / c.rev * 100).toFixed(1) + '%' : '—') + '</td>' +
      '<td>' + n0(c.alloc) + '</td>' +
      '<td><b>' + n0(c.profit) + '</b></td>' +
      '</tr>';

    const agg = (list, label, indent) => {
      const vol = list.reduce((s, c) => s + c.vol, 0);
      const rev = list.reduce((s, c) => s + c.rev, 0);
      const vc = list.reduce((s, c) => s + c.vc, 0);
      const gross = rev - vc;
      const alloc = list.reduce((s, c) => s + c.alloc, 0);
      return '<tr class="sum">' +
        '<td style="padding-left:' + (indent ? '26px' : '10px') + '">' + esc(label) + '</td>' +
        '<td>' + n1(vol) + '</td><td>—</td><td>' + n0(rev) + '</td><td>' + n0(vc) + '</td>' +
        '<td><b>' + n0(gross) + '</b></td><td>' + (rev ? (gross / rev * 100).toFixed(1) + '%' : '—') + '</td>' +
        '<td>' + n0(alloc) + '</td><td><b>' + n0(gross - alloc) + '</b></td></tr>';
    };

    let html = '<table class="dt geo"><thead><tr>' +
      '<th>市场 · 产品</th><th>销量 千单位</th><th>均价</th><th>收入 千€</th><th>变动成本</th>' +
      '<th>毛利</th><th>毛利率</th><th>期间费用分摊</th><th>分摊后利润</th></tr></thead><tbody>';

    G.markets.forEach((mkt) => {
      const list = G.cells.filter((c) => c.mkt === mkt);
      html += '<tr class="axis"><td colspan="9">' + esc(mkt) + '</td></tr>';
      list.forEach((c) => { html += rowHtml(c, c.prod, true); });
      html += agg(list, '小计', false);
    });
    if (G.residual != null && Math.abs(G.residual) > 1) {
      html += '<tr class="sum"><td>大客户订单 / 汇率尾差</td><td>—</td><td>—</td><td>' + n0(G.residual) +
        '</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>';
    }
    html += agg(G.cells, '公司合计', false);
    html += '</tbody></table>' +
      '<p class="uc-note">口径：<b>收入</b> = 销量 × 均价（美国按 ' + (G.fx ? (1 / G.fx).toFixed(3) : '—') + ' 折欧元）；' +
      '<b>变动成本</b> = 该产品在损益表的变动成本总额，按各市场销量占比分摊；' +
      '<b>期间费用分摊</b> = 营销和销售 + 杂项 + 折旧，按各格收入占比分摊。<b>毛利是硬数据，分摊后利润是估算</b>。</p>';

    box.innerHTML = html;
  }

  /* ---------------- 估算 vs 实际 ---------------- */
  const UNIT_ITEMS = ['原材料购买', '生产人员成本', '运输', '库存改变'];

  function unitCostData(d) {
    const me = d.me;
    const P = pnlCtx(d);
    if (!P) return null;
    const prodNames = ['止痛药Pylenol', '抗氧化剂Revitalox'];

    /* 平台直接给的单位可变生产成本（概要 · 制造口径） */
    const plat = [];
    d.metrics.forEach((m) => {
      const path = (m.group || '') + ' ' + (m.section || '') + ' ' + m.label;
      if (!/单位可变生产成本/.test(path)) return;          // 该词常在 section 里
      if ((m.group || '').indexOf('概要') < 0) return;
      const parts = m.label.split('/');
      if (parts.length < 2) return;
      if (m.values[me] == null) return;
      plat.push({ prod: parts[0].trim(), region: parts[1].trim(), v: m.values[me] });
    });

    /* 损益表：分产品变动成本（原材料 + 人工 + 运输 + 库存改变） */
    const perProd = prodNames.map((n) => {
      let cost = null;
      d.metrics.forEach((m) => {
        if (m.group !== P.group) return;
        if ((m.section || '').indexOf(n) < 0) return;
        if (UNIT_ITEMS.indexOf(m.label) < 0) return;
        if (m.values[me] == null) return;
        cost = (cost || 0) + m.values[me];
      });
      const volM = d.metrics.find((m) => /销售额总计/.test(m.label) && m.label.indexOf(n) >= 0);
      const vol = volM && volM.values[me] != null ? volM.values[me] : null;
      return { name: n, cost: cost, vol: vol, unit: (cost != null && vol) ? cost / vol : null };
    });

    const vcAll = P.get('可变成本总和', me);
    const dep = (P.get('厂房', me) || 0) + (P.get('机器', me) || 0);
    const rev = P.get('净销售额', me);
    const mk = P.get('营销和销售成本总和', me) || 0;
    const misc = P.get('杂费成本总和', me) || 0;
    const ebit = P.get('息税前利润（EBIT）', me);
    const net = P.get('本回合利润', me);
    const volAll = (seriesFrom(d, { labels: ['各市场总销售'], scope: 'all' }) || {})[me];
    const q = (volAll || perProd.reduce((s, x) => s + (x.vol || 0), 0)) || null;

    return {
      plat: plat,
      perProd: perProd,
      vcAll: vcAll, dep: dep, rev: rev, vol: q,
      unitVC: (vcAll != null && q) ? vcAll / q : null,
      unitDep: (dep && q) ? dep / q : null,
      unitFull: (vcAll != null && q) ? (vcAll + dep) / q : null,
      mk: mk, misc: misc, ebit: ebit, net: net,
      unitFullAll: (vcAll != null && q) ? (vcAll + dep + mk + misc) / q : null,
      unitEbit: (ebit != null && q) ? ebit / q : null,
      unitNet: (net != null && q) ? net / q : null,
      ebitPct: (rev && ebit != null) ? ebit / rev * 100 : null,
      netPct: (rev && net != null) ? net / rev * 100 : null,
      unitRev: (rev != null && q) ? rev / q : null,
      unitGM: (rev != null && vcAll != null && q) ? (rev - vcAll - dep) / q : null,
      gmPct: (rev && vcAll != null) ? (rev - vcAll - dep) / rev * 100 : null
    };
  }

  function renderUnitCost(d) {
    const box = $('#unit-cost');
    if (!box) return;
    const U = unitCostData(d);
    if (!U || U.unitVC == null) { box.innerHTML = '<div class="empty"><b>缺损益表数据</b><div>用平台「下载到Excel」导出后拖进来</div></div>'; return; }
    const n2 = (v) => (v == null ? '—' : fmt(v, 2));
    const n0 = (v) => (v == null ? '—' : fmt(v, 0));

    const platRegions = [];
    U.plat.forEach((p) => { if (platRegions.indexOf(p.region) < 0) platRegions.push(p.region); });
    const platRow = (prod) => {
      const cells = platRegions.map((rg) => {
        const hit = U.plat.find((p) => p.prod === prod && p.region === rg);
        return '<td>' + (hit ? n2(hit.v) : '—') + '</td>';
      }).join('');
      return '<tr><td>' + esc(prod) + '</td>' + cells + '</tr>';
    };

    box.innerHTML =
      '<div class="uc-grid">' +
      /* 左：平台口径 */
      '<div><div class="uc-h">① 平台直接给的「单位可变生产成本」<span class="pill">结果 → 概要</span></div>' +
      '<table class="dt uc"><thead><tr><th>产品</th>' + platRegions.map((r) => '<th>' + esc(r) + ' 厂</th>').join('') + '</tr></thead><tbody>' +
      U.perProd.map((p) => platRow(p.name)).join('') +
      '</tbody></table>' +
      '<p class="uc-note">口径：只算生产环节的单位变动成本（原料 + 直接人工 + 变动制造费用），<b>不含运费、不含库存变动、不含折旧</b>。这是平台官方口径，用来做"跟我们自己的单位成本比"。</p></div>' +

      /* 右：本回合实际 */
      '<div><div class="uc-h">② 本回合实际（损益表推算）<span class="pill">结果 → 损益表</span></div>' +
      '<table class="dt uc"><thead><tr><th>项目</th><th>千欧元</th><th>欧元/单位</th></tr></thead><tbody>' +
      '<tr><td>销量</td><td>' + n2(U.vol) + ' 千单位</td><td>—</td></tr>' +
      '<tr><td>变动成本</td><td>' + n0(U.vcAll) + '</td><td><b>' + n2(U.unitVC) + '</b></td></tr>' +
      '<tr><td>＋ 折旧（厂房+机器）</td><td>' + n0(U.dep) + '</td><td>' + n2(U.unitDep) + '</td></tr>' +
      '<tr class="sum"><td>= 单位完全制造成本</td><td>' + n0((U.vcAll || 0) + (U.dep || 0)) + '</td><td><b>' + n2(U.unitFull) + '</b></td></tr>' +
      '<tr><td>＋ 营销和销售成本</td><td>' + n0(U.mk) + '</td><td>' + n2(U.mk / (U.vol || 1)) + '</td></tr>' +
      '<tr><td>＋ 杂项费用</td><td>' + n0(U.misc) + '</td><td>' + n2(U.misc / (U.vol || 1)) + '</td></tr>' +
      '<tr class="sum"><td>= 单位全成本</td><td>' + n0((U.vcAll || 0) + (U.dep || 0) + U.mk + U.misc) + '</td><td><b>' + n2(U.unitFullAll) + '</b></td></tr>' +
      '<tr><td>收入（净销售额）</td><td>' + n0(U.rev) + '</td><td>' + n2(U.unitRev) + '</td></tr>' +
      '<tr class="sum"><td>= 单位经营利润（EBIT）</td><td>' + n0(U.ebit) + '</td><td><b>' + n2(U.unitEbit) + '</b>（' + (U.ebitPct == null ? '—' : U.ebitPct.toFixed(1)) + '%）</td></tr>' +
      '<tr><td>－ 利息与税</td><td>' + n0((U.ebit || 0) - (U.net || 0)) + '</td><td>' + n2((U.unitEbit || 0) - (U.unitNet || 0)) + '</td></tr>' +
      '<tr class="sum"><td>= 单位净利润</td><td>' + n0(U.net) + '</td><td><b>' + n2(U.unitNet) + '</b>（' + (U.netPct == null ? '—' : U.netPct.toFixed(1)) + '%）</td></tr>' +
      '</tbody></table>' +
      '<p class="uc-note">口径：<b>千欧元 ÷ 千单位 = 欧元/单位</b>，两个"千"约掉，所以数值可直接当每单位看。完全成本里摊了折旧，用来判断"这个价格到底赚不赚"。</p></div>' +
      '</div>' +

      /* 分产品 */
      '<div class="uc-h" style="margin-top:14px">③ 分产品：销售口径 vs 平台口径</div>' +
      '<table class="dt uc"><thead><tr><th>产品</th><th>销量 千单位</th><th>变动成本 千欧元</th><th>单位变动成本 欧元/单位</th><th>平台口径 欧元/单位</th><th>差额</th></tr></thead><tbody>' +
      U.perProd.map((p) => {
        const platProd = U.plat.filter((x) => x.prod === p.name);
        const platTxt = platProd.length ? platProd.map((x) => x.region + ' ' + n2(x.v)).join(' / ') : '—';
        const platAvg = platProd.length ? platProd.reduce((s, x) => s + (x.v || 0), 0) / platProd.length : null;
        const diff = (p.unit != null && platAvg != null) ? p.unit - platAvg : null;
        return '<tr><td>' + esc(p.name) + '</td><td>' + n2(p.vol) + '</td><td>' + n0(p.cost) + '</td>' +
          '<td><b>' + n2(p.unit) + '</b></td><td>' + platTxt + '</td>' +
          '<td>' + (diff == null ? '—' : (diff >= 0 ? '+' : '') + diff.toFixed(2)) + '</td></tr>';
      }).join('') +
      '</tbody></table>' +
      '<p class="uc-note">差额＝销售口径 − 平台口径，主要是<b>运费 + 库存变动</b>摊销（库存增加会把固定成本压在存货里，让当期单位成本变好看，反之变差）。</p>' +

      '<p class="uc-src">数据出处：' +
      '<b>①</b> 结果 → 概要 → 「单位可变生产成本, 欧元」4 行（产品 × 产区）；' +
      '<b>②</b> 结果 → 损益表 → 「可变成本总和」「厂房」「机器」「净销售额」；' +
      '<b>③</b> 结果 → 市场报告 → 「销售额总计, 千单位」与「各市场总销售，千单位」。' +
      '全部来自平台导出的 Excel，可在「数据 → 全量表」里逐行核对。</p>';
  }

  /* ---------------- 视图：趋势 ---------------- */
  function roundIndex(name) {
    const m = String(name || '').match(/(\d+)/);
    return m ? parseInt(m[1], 10) : 999;
  }
  function orderedSets() {
    return S.sets.map((s, i) => ({ s: s, i: i }))
      .sort((a, b) => (roundIndex(a.s.round) - roundIndex(b.s.round)) || (a.i - b.i))
      .map((x) => x.s);
  }

  /** 指标"族名"：去掉单位后缀，用于跨回合/跨来源（HTML↔Excel）对齐同一指标 */
  function familyOf(label) {
    return clean(label).split(/[,，;；:：(（]/)[0].trim();
  }
  /** 在某个回合里找出与给定指标同一个"族"的指标 */
  function findFamily(d, m0) {
    if (!d || !m0) return null;
    const fam = familyOf(m0.label);
    const cands = d.metrics.filter((m) => Object.keys(m.values).length >= 2);
    let hit = cands.find((m) => m.label === m0.label);
    if (hit) return hit;
    hit = cands.find((m) => familyOf(m.label) === fam
      && (!m0.group || !m.group || m.group === m0.group || m.group.indexOf(m0.group) === 0 || m0.group.indexOf(m.group) === 0));
    if (hit) return hit;
    hit = cands.find((m) => familyOf(m.label) === fam);
    if (hit) return hit;
    return findMetric(d, [fam]);
  }

  function renderTrend() {
    const sets = orderedSets();
    const c = chart('c-trend');
    const m0 = pickMetric(ds());
    if (sets.length < 2) {
      noData('c-trend', '再拖入一个回合的数据（每回合一个 Excel/HTML）即可看到趋势');
      noData('c-ranktrend', '需要 ≥2 回合');
      $('#trend-sub').textContent = '已载入 ' + sets.length + ' 个回合';
      return;
    }
    const label = m0 ? m0.label : '累计收益';
    $('#trend-sub').textContent = '指标：' + label + ' · 回合：' + sets.map((s) => s.round).join(' → ');

    const rounds = sets.map((s) => s.round);
    const allTeams = [];
    sets.forEach((s) => s.teams.forEach((t) => { if (!allTeams.includes(t)) allTeams.push(t); }));
    let show = [...S.picked].filter((t) => allTeams.includes(t));
    if (!show.length) { const d = ds(); show = [d.me].filter(Boolean); }
    if (!show.length) show = allTeams.slice(0, 6);

    const series = show.map((t, i) => ({
      name: t, type: 'line', smooth: true, symbolSize: 6, connectNulls: true,
      lineStyle: { width: t === (ds().me) ? 3 : 1.6, color: colorOf(t, i) },
      itemStyle: { color: colorOf(t, i) },
      emphasis: { focus: 'series' },
      data: sets.map((s) => {
        const m = findFamily(s, m0);
        return m && m.values[t] != null ? m.values[t] : null;
      })
    }));

    c.setOption({
      backgroundColor: 'transparent',
      grid: Object.assign({}, baseGrid, { bottom: 50, left: 60 }),
      tooltip: { trigger: 'axis', backgroundColor: '#0e1725', borderColor: '#2c3d52', textStyle: { color: '#e6edf6', fontSize: 12 }, valueFormatter: (v) => (v == null ? '—' : fmt(v, 2)) },
      legend: { bottom: 0, textStyle: { color: '#9fb0c6', fontSize: 11 }, itemWidth: 10, itemHeight: 8 },
      xAxis: { type: 'category', data: rounds, boundaryGap: false, axisLabel: AXT, axisLine: AXISLINE },
      yAxis: { type: 'value', axisLabel: Object.assign({ formatter: fmtShort }, AXT), axisLine: AXISLINE, splitLine: SPLIT },
      series: series
    }, true);

    // 排名变化
    const cumKey = '累计收益';
    const rankLines = [];
    sets.forEach((s) => {
      const m = findMetric(s, [cumKey]) || coreMetric(s);
      if (!m) return;
      const sorted = s.teams.filter((t) => m.values[t] != null).sort((a, b) => m.values[b] - m.values[a]);
      sorted.forEach((t, idx) => {
        let line = rankLines.find((l) => l.name === t);
        if (!line) { line = { name: t, data: [] }; rankLines.push(line); }
        line.data.push(idx + 1);
      });
    });
    const pickTeams = show.length ? show : rankLines.slice(0, 6).map((l) => l.name);
    const c2 = chart('c-ranktrend');
    c2.setOption({
      backgroundColor: 'transparent',
      grid: Object.assign({}, baseGrid, { bottom: 50, left: 44 }),
      tooltip: { trigger: 'axis', backgroundColor: '#0e1725', borderColor: '#2c3d52', textStyle: { color: '#e6edf6' } },
      legend: { bottom: 0, textStyle: { color: '#9fb0c6', fontSize: 10.5 }, itemWidth: 9, itemHeight: 7 },
      xAxis: { type: 'category', data: rounds, axisLabel: AXT, axisLine: AXISLINE },
      yAxis: {
        type: 'value', inverse: true, min: 1, max: allTeams.length, minInterval: 1,
        interval: allTeams.length <= 14 ? 1 : undefined,
        axisLabel: AXT, axisLine: AXISLINE, splitLine: SPLIT
      },
      series: rankLines.filter((l) => pickTeams.includes(l.name)).map((l, i) => ({
        name: l.name, type: 'line', step: false, connectNulls: true, symbolSize: 7,
        lineStyle: { width: l.name === ds().me ? 3 : 1.4, color: colorOf(l.name, i) },
        itemStyle: { color: colorOf(l.name, i) },
        data: l.data
      }))
    }, true);

  }

  /* ---------------- 视图：表格 ---------------- */

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  /* ---------------- 指标下拉 / 队伍列表 ---------------- */
  function pickMetric(d) {
    if (!d) return null;
    if (S.metricKey) {
      const hit = d.metrics.find((m) => keyOf(m) === S.metricKey);
      if (hit) return hit;
    }
    return coreMetric(d);
  }
  const keyOf = (m) => [m.group, m.section, m.label].join('|');

  function buildMetricSelect() {
    const d = ds();
    const sel = $('#metric-select');
    if (!d) { sel.innerHTML = ''; return; }
    const seen = new Set();
    const opts = [];
    d.metrics.forEach((m) => {
      const k = keyOf(m);
      if (seen.has(k)) return;
      seen.add(k);
      opts.push('<option value="' + esc(k) + '">' + esc((m.group ? m.group + ' · ' : '') + (m.section ? m.section + ' / ' : '') + m.label) + '</option>');
    });
    const cur = coreMetric(d);
    if (!S.metricKey && cur) S.metricKey = keyOf(cur);
    sel.innerHTML = opts.join('');
    sel.value = S.metricKey;
    if (!sel.value && opts.length) { sel.selectedIndex = 0; S.metricKey = sel.value; }
  }

  function buildTeamList() {
    const d = ds();
    const box = $('#teamlist');
    if (!d) { box.innerHTML = ''; return; }
    if (!S.picked.size) {
      const cum = findMetric(d, K.cum);
      const top = cum ? d.teams.slice().sort((a, b) => (cum.values[b] || 0) - (cum.values[a] || 0)).slice(0, 3) : d.teams.slice(0, 3);
      if (d.me) S.picked.add(d.me);
      top.forEach((t) => S.picked.add(t));
    }
    box.innerHTML = d.teams.map((t, i) =>
      '<label class="teamrow ' + (t === d.me ? 'me' : '') + '">' +
      '<input type="checkbox" data-team="' + esc(t) + '"' + (S.picked.has(t) ? ' checked' : '') + '>' +
      '<span class="sw" style="background:' + colorOf(t, i) + '"></span>' + esc(t) + (t === d.me ? ' · 我' : '') +
      '<button class="rename" data-rename="' + esc(t) + '" title="改名 / 合并到别的组名">⇄</button>' +
      '</label>'
    ).join('');
    box.querySelectorAll('input[type=checkbox]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const t = cb.getAttribute('data-team');
        if (cb.checked) S.picked.add(t); else S.picked.delete(t);
        renderAll();
      });
    });
    box.querySelectorAll('[data-rename]').forEach((b) => {
      b.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const from = b.getAttribute('data-rename');
        const v = prompt(
          '把「' + from + '」合并到哪个组名？\n\n' +
          '· 同一支队换个叫法时用这里，例如输入 Yellow，\n' +
          '  之后所有回合里「' + from + '」的数据都会算作 Yellow。\n' +
          '· 留空或输回原名＝取消合并。', aliasOf(from));
        if (v === null) return;
        setAlias(from, v);
      });
    });
  }

  function buildMeSelect() {
    const d = ds();
    const sel = $('#me-select');
    if (!d) { sel.innerHTML = '<option>—</option>'; return; }
    sel.innerHTML = d.teams.map((t) => '<option value="' + esc(t) + '"' + (t === d.me ? ' selected' : '') + '>' + esc(t) + '</option>').join('');
  }

  function buildRounds() {
    const box = $('#rounds');
    box.innerHTML = S.sets.map((s, i) =>
      '<span class="chip ' + (i === S.active ? 'on' : '') + '" data-i="' + i + '">' +
      esc(s.round) + ' <span class="pill">' + s.teams.length + '队</span>' +
      (S.sets.length > 1 ? '<span class="x" data-del="' + i + '">×</span>' : '') +
      '</span>'
    ).join('');
    box.querySelectorAll('.chip').forEach((el) => {
      el.setAttribute('title', '点击切换 · 双击改名');
      el.addEventListener('dblclick', (ev) => {
        ev.preventDefault();
        const i = +el.getAttribute('data-i');
        const v = prompt('回合名称（决定趋势图的先后顺序，含数字即可）', S.sets[i].round);
        if (v && v.trim()) {
          S.sets[i].round = v.trim();
          saveSets();
          boot();
        }
      });
      el.addEventListener('click', (e) => {
        if (e.target.hasAttribute('data-del')) {
          const i = +e.target.getAttribute('data-del');
          S.sets.splice(i, 1);
          S.active = Math.max(0, Math.min(S.active, S.sets.length - 1));
          S.metricKey = '';
          S.picked.clear();
          saveSets();
          boot();
          return;
        }
        S.active = +el.getAttribute('data-i');
        S.metricKey = '';
        S.picked.clear();
        boot();
      });
    });
  }

  /* ---------------- 渲染总调度 ---------------- */
  const ALL_CHARTS = {
    overview: ['c-rank', 'c-scatter'],
    diag: [],
    review: ['c-waterfall', 'c-margin', 'c-trend', 'c-ranktrend'],
    record: []
  };

  function renderAll() {
    const d = ds();
    if (!d) return empty();
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-' + S.view));
    // 释放不用的图表，避免串位
    Object.keys(ALL_CHARTS).forEach((k) => {
      if (k !== S.view) clearCharts(ALL_CHARTS[k]);
    });
    if (S.view === 'overview') renderOverview();
    else if (S.view === 'diag') renderAction();
    else if (S.view === 'review') { renderPnl(); renderTrend(); renderUnitCost(d); renderGeoProfit(d); renderFlow(d); renderElasticity(d); }
    else if (S.view === 'record') renderRecord();
  }

  function empty() {
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', false));
    const main = $('#main');
    let e = document.getElementById('emptybox');
    if (!e) {
      e = document.createElement('div');
      e.id = 'emptybox';
      e.className = 'empty';
      main.appendChild(e);
    }
    e.innerHTML = '<b>先载入一份结果数据</b>' +
      '<div>在 Cesim 平台「结果」页点 <code>下载到Excel</code>，把文件拖进左侧虚线框即可。</div>' +
      '<div>也可以另存结果页 (Ctrl+S) 后拖入 .html；或者点右上角「示例回合」看看效果。</div>';
  }

  function clearEmpty() {
    const e = document.getElementById('emptybox');
    if (e) e.remove();
  }

  /* ---------------- 启动 / 事件 ---------------- */
  function boot() {
    clearEmpty();
    buildRounds();
    buildMeSelect();
    buildMetricSelect();
    buildTeamList();
    applyHash();
    if (!S.sets.length) { empty(); return; }
    renderAll();
  }

  function applyHash() {
    const m = (location.hash || '').match(/#(overview|diag|review|record)/);
    if (!m) return;
    S.view = m[1];
    document.querySelectorAll('#nav button').forEach((x) => x.classList.toggle('on', x.getAttribute('data-view') === S.view));
  }

  function addDatasets(list, replace) {
    if (!list || !list.length) return;
    if (replace) { S.sets = []; S.active = 0; S.metricKey = ''; S.picked.clear(); }
    list.forEach((dsx) => {
      const same = S.sets.findIndex((s) => s.round === dsx.round && s.teams.join() === dsx.teams.join());
      if (same >= 0) S.sets[same] = dsx; else S.sets.push(dsx);
    });
    // 自动选“我方”：优先有 me 标记的；没有标记的回合沿用已识别到的我方
    const knownMe = (S.sets.find((s) => s.me) || {}).me;
    if (knownMe) S.sets.forEach((s) => { if (!s.me && s.teams.indexOf(knownMe) >= 0) s.me = knownMe; });
    // 默认打开"最新"的那个回合
    for (let i = S.sets.length - 1; i >= 0; i--) { if (S.sets[i].me) { S.active = i; break; } }
    saveSets();
    boot();
  }

  /* ---------------- 本地持久化（避免每回合重复拖文件） ---------------- */
  const LS_KEY = 'cesim-viz-sets-v2';
  function saveSets() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(S.sets)); } catch (e) { /* 隐私模式忽略 */ }
  }
  function loadSaved() {
    try {
      const t = localStorage.getItem(LS_KEY);
      const arr = t ? JSON.parse(t) : null;
      return Array.isArray(arr) && arr.length ? arr : null;
    } catch (e) { return null; }
  }

  async function handleFiles(files) {
    const all = [];
    for (const f of files) {
      const r = await readFile(f);
      r.forEach((x) => all.push(x));
    }
    if (!all.length) return;
    addDatasets(all, S.sets.length === 0);
  }

  function wire() {
    const on = (sel, ev, fn) => { const el = document.querySelector(sel); if (el) el.addEventListener(ev, fn); };
    on('#btn-open', 'click', () => { const f = $('#file'); if (f) f.click(); });
    on('#file', 'change', (e) => {
      handleFiles([...e.target.files]);
      e.target.value = '';
    });

    const dz = $('#dz');
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('hot'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('hot'); }));
    dz.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) handleFiles([...e.dataTransfer.files]); });
    document.addEventListener('dragover', (e) => e.preventDefault());
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      if (e.dataTransfer && e.dataTransfer.files.length) handleFiles([...e.dataTransfer.files]);
    });

    on('#btn-demo', 'click', () => {
      const demo = window.__CESIM_DEMO__;
      if (!demo) return alert('没有内置示例，请直接载入你的数据文件。');
      try {
        const list = fromJson(demo, '示例');
        addDatasets(list, S.sets.length === 0);
      } catch (err) { alert('示例载入失败：' + err.message); }
    });

    on('#btn-clear', 'click', () => {
      if (!S.sets.length) return;
      if (!confirm('清空已载入的 ' + S.sets.length + ' 个回合？')) return;
      S.sets = []; S.active = 0; S.metricKey = ''; S.picked.clear(); S.tableGroup = '';
      try { localStorage.removeItem(LS_KEY); } catch (e) { }
      boot();
      empty();
    });

    on('#nav', 'click', (e) => {
      const b = e.target.closest('button[data-view]');
      if (!b) return;
      S.view = b.getAttribute('data-view');
      document.querySelectorAll('#nav button').forEach((x) => x.classList.toggle('on', x === b));
      renderAll();
    });

    on('#metric-select', 'change', (e) => {
      S.metricKey = e.target.value;
      if (S.view !== 'review') {
        S.view = 'review';
        document.querySelectorAll('#nav button').forEach((x) => x.classList.toggle('on', x.getAttribute('data-view') === 'review'));
      }
      renderAll();
    });

    on('#me-select', 'change', (e) => {
      const me = e.target.value;
      S.sets.forEach((s) => { if (s.teams.indexOf(me) >= 0) s.me = me; });
      S.picked.add(me);
      saveSets();
      buildTeamList();
      renderAll();
    });


    document.querySelectorAll('[data-png]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.getAttribute('data-png');
        const c = charts[id];
        if (!c) return;
        const url = c.getDataURL({ pixelRatio: 2, backgroundColor: '#0b0f16' });
        const a = document.createElement('a');
        a.href = url;
        a.download = (ds() ? ds().round : 'chart') + '_' + id + '.png';
        a.click();
      });
    });
  }


  function csvCell(v) {
    const s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /* ---------------- 初始化 ---------------- */
  document.addEventListener('DOMContentLoaded', () => {
    loadAliases();
    loadWeights();
    loadJournal();
    loadAI();
    try { S.snapMode = localStorage.getItem('cesim-viz-snapmode') || 'diff'; } catch (e) {}
    wire();
    const saved = loadSaved();
    if (saved) { S.sets = saved.map(recanon); boot(); return; }
    const demo = window.__CESIM_DEMO__;
    if (demo) {
      try { addDatasets(fromJson(demo, '示例'), true); return; } catch (e) { console.warn(e); }
    }
    empty();
  });

  /* =========================================================
     视图：记录官（8 类清单 / 决策快照 / 5 行复盘 / 预估偏差 / 存档导出）
     对应「记录官」职责：平台是当期快照且会重置，记录要的是跨期且不丢
     ========================================================= */

  /** 从回合名里取编号（"pr02" → 2，"练习回合2" → 2） */
  function roundNo(name) {
    const m = String(name == null ? '' : name).match(/(\d+)/);
    return m ? { n: parseInt(m[1], 10), raw: m[1] } : null;
  }
  /** 已结算回合 → 正在决策的下一回合名（保留零填充） */
  function nextRoundLabel(name) {
    const r = roundNo(name);
    if (!r) return '';
    return String(name).replace(/(\d+)/, String(r.n + 1).padStart(r.raw.length, '0'));
  }

  const J_KEY = 'cesim-viz-journal-v1';
  let JOURNAL = {};

  function loadJournal() {
    try {
      const raw = localStorage.getItem(J_KEY);
      JOURNAL = raw ? JSON.parse(raw) : {};
    } catch (e) { JOURNAL = {}; }
    if (!JOURNAL || typeof JOURNAL !== 'object') JOURNAL = {};
  }
  function saveJournal() {
    try { localStorage.setItem(J_KEY, JSON.stringify(JOURNAL)); } catch (e) { /* ignore */ }
  }
  function entryOf(d, create) {
    const k = d ? (d.round || '未命名回合') : '';
    if (!k) return null;
    if (!JOURNAL[k] && create) JOURNAL[k] = { checks: {}, note: {}, est: {}, meta: {} };
    const e = JOURNAL[k] || {};
    e.checks = e.checks || {}; e.note = e.note || {}; e.est = e.est || {}; e.meta = e.meta || {};
    return e;
  }

  /** 决策快照：把当期"我们到底填了什么"抽出来存证 */
  function snapshotOf(d) {
    const me = d.me;
    const rows = [];
    const push = (label, vals, asc, unit) => {
      if (!vals || vals[me] == null) return;
      const arr = d.teams.map((t) => vals[t]).filter((v) => v != null);
      const rk = rankPos(vals, me, !!asc);
      rows.push({ label: label, me: vals[me], med: median(arr), pos: rk.pos, n: rk.n, unit: unit || '' });
    };

    // 价格：每个产品×市场一格
    d.metrics.forEach((m) => {
      if (!/每单位价格/.test((m.group || '') + ' ' + (m.section || ''))) return;
      const prod = (m.section || '').split('/').pop().trim();
      push(prod + ' · ' + m.label, m.values, true, '');
    });

    push('广告', seriesFrom(d, { labels: ['广告'], scope: 'all', g: '概要' }), false);
    push('客户关怀', seriesFrom(d, { labels: ['客户关怀'], scope: 'all', g: '概要' }), false);
    push('质量管理', seriesFrom(d, { labels: ['质量管理'], scope: 'all', g: '概要' }), false);
    push('生产规模合计', seriesFrom(d, { labels: ['生产规模'], scope: 'all', agg: 'sum' }), false, '千单位');
    push('换班班数', seriesFrom(d, { labels: ['换班班数'], scope: 'all', agg: 'avg' }), false);
    push('短期贷款', seriesFrom(d, { labels: ['短期贷款'], scope: 'all', g: '概要' }), true);
    push('长期贷款', seriesFrom(d, { labels: ['长期贷款'], scope: 'all', g: '资产负债表' }), true);
    push('现金及等价物', seriesFrom(d, { labels: ['现金及现金等价物'], scope: 'all', g: '概要' }), false);
    return rows;
  }

  const KEY10 = [
    ['市场份额', { labels: ['市场份额'], scope: 'all', g: '市场报告' }],
    ['销量', { labels: ['各市场总销售'], scope: 'all' }],
    ['单位成本', { labels: ['单位可变生产成本'] }],
    ['毛利率', { labels: ['毛利率'] }],
    ['EBIT', { labels: ['息税前利润'] }],
    ['现金', { labels: ['现金及现金等价物'], scope: 'all', g: '概要' }],
    ['产权比例', { labels: ['产权比例'] }],
    ['库存', { labels: ['期末库存'], scope: 'all', g: '市场报告' }],
    ['缺货', { labels: ['未满足需求'], scope: 'all', g: '物流报告' }],
    ['累计收益', { labels: ['累计收益'] }]
  ];

  const REC_CHECKS = [
    { id: 'r1', name: '对手价格 + 广告 + 份额', hint: '结果 → 市场报告（唯一能预判对手的依据）' },
    { id: 'r2', name: '我方完整决策快照', hint: '6 个价格 / 广告 / 关怀 / 质量 / 产量 / 贷款' },
    { id: 'r3', name: '平台导出的 Excel 原件', hint: '结果页「下载到Excel」，一次点击保住全部报表' },
    { id: 'r4', name: '10 个关键结果数', hint: '份额/销量/单位成本/毛利/EBIT/现金/权益率/库存/缺货/累计收益' },
    { id: 'r5', name: '参数变化', hint: '市场前景：原材料 / 工资乘数 / 折旧 / 税率' },
    { id: 'r6', name: '假设与理由（5 行复盘）', hint: '下方复盘框，写满"假设"即算完成' },
    { id: 'r7', name: '现金滚动 + 贷款余额', hint: '提前一轮发现会不会被迫借高息短贷' },
    { id: 'r8', name: '决策归属与时间', hint: '谁填的、几点提交，出事故能追溯' }
  ];

  function recCtx(d) {
    const me = d.me;
    const snap = snapshotOf(d);
    const get = (spec) => seriesFrom(d, spec);
    const priceRows = snap.filter((r) => /·/.test(r.label) && /欧元|美元|芬兰|美国|法国/.test(r.label));
    const ad = get({ labels: ['广告'], scope: 'all', g: '概要' });
    const share = get({ labels: ['市场份额'], scope: 'all', g: '市场报告' });
    const prod = get({ labels: ['生产规模'], scope: 'all', agg: 'sum' });
    const cash = get({ labels: ['现金及现金等价物'], scope: 'all', g: '概要' });
    const loan = get({ labels: ['短期贷款'], scope: 'all', g: '概要' });
    const keyCount = KEY10.filter(([, spec]) => { const v = get(spec); return v && v[me] != null; }).length;
    return {
      snap: snap,
      priceRows: priceRows,
      keyCount: keyCount,
      hasPrice: priceRows.length > 0,
      hasAd: !!(ad && ad[me] != null),
      hasShare: !!(share && share[me] != null),
      hasProd: !!(prod && prod[me] != null),
      hasCash: !!(cash && cash[me] != null),
      hasLoan: !!(loan && loan[me] != null),
      isExcel: /\.(xls|xlsx|xlsm)$/i.test(d.source || '')
    };
  }

  function autoCheck(id, d, c, j) {
    switch (id) {
      case 'r1': return c.hasPrice && c.hasAd && c.hasShare;
      case 'r2': return c.hasPrice && c.hasProd;
      case 'r3': return c.isExcel;
      case 'r4': return c.keyCount >= 7;
      case 'r5': return null;                                  // 只能人工确认
      case 'r6': return !!(j.note && (j.note.assume || '').trim());
      case 'r7': return c.hasCash && c.hasLoan;
      case 'r8': return !!(j.meta && (j.meta.by || '').trim() && (j.meta.at || '').trim());
      default: return false;
    }
  }

  const REC_NOTE_FIELDS = [
    { k: 'assume', no: '①', name: '假设',
      rule: '写"当时认为会发生什么 + 依据"，而且要能被下一轮的数字验证。没有事先写就用「据数据反推：」开头，别假装当时想到了。',
      bad: '不要写「我们认为市场会变好」——没法验证就等于没写。' },
    { k: 'decide', no: '②', name: '决策',
      rule: '只写具体数字：6 个报价、产量、广告与关怀投入、贷款额度。让三个月后的自己能照着复现当时填了什么。',
      bad: '不要写「加大营销力度」——加了多少？' },
    { k: 'result', no: '③', name: '结果',
      rule: '只写平台给的数字：净利润、名次、累计收益、毛利率、产能利用率、库存与缺货。不写判断，只写事实。',
      bad: '不要写「表现不错」——不错是几分？' },
    { k: 'gap', no: '④', name: '偏差',
      rule: '拿 ③ 的结果去对 ① 的假设：差在哪、为什么差。有预估就引用预估偏差，有诊断就引用命中的那条。',
      bad: '不要把偏差写成「运气不好」——要指到具体环节。' },
    { k: 'next', no: '⑤', name: '下轮动作',
      rule: '写到 Cesim 的具体决策页 + 具体数值，下一回合结束能验收"做了没、有没有用"。',
      bad: '不要写「优化成本结构」——优化哪个科目、多少？' }
  ];

  /** 每一行的「可引用事实」：从本回合数据里现算，供填写时照着抄 */
  function noteFacts(d) {
    const me = d.me;
    const D = diagData(d);
    const P = pnlCtx(d);
    const n = (v, dp) => (v == null || !isFinite(v) ? '—' : fmt(v, dp == null ? 0 : dp));
    const sv = (k, t) => (D.raw[k] && D.raw[k][t] != null ? D.raw[k][t] : null);
    const rankOf = (k) => {
      if (!D.raw[k]) return '';
      const arr = d.teams.filter((t) => D.raw[k][t] != null).sort((a, b) => D.raw[k][b] - D.raw[k][a]);
      const p = arr.indexOf(me) + 1;
      return p ? p + '/' + arr.length : '';
    };
    const priceCells = d.metrics.filter((m) => /每单位价格/.test((m.group || '') + ' ' + (m.section || '')));
    const priceRows = priceCells.map((m) => {
      const arr = d.teams.filter((t) => m.values[t] != null).sort((a, b) => m.values[a] - m.values[b]);
      const prod = (m.section || '').split('/').pop().trim();
      return { t: prod + ' · ' + m.label.replace(/,.+$/, ''), me: m.values[me], lo: m.values[arr[0]], hi: m.values[arr[arr.length - 1]] };
    });
    const dg = runDiag(d, me);
    const top = dg.found[0];
    const est = P && P.get('本回合利润', me);
    const j = entryOf(d, true);

    return {
      assume: [
        '我的价格位次 ' + (D.der.priceRank[me] == null ? '—' : D.der.priceRank[me].toFixed(1)) + '/12（1＝最便宜）',
        '广告（全公司合计） ' + n(sv('ad', me)) + '（中位 ' + n(median(d.teams.map((t) => sv('ad', t)).filter((v) => v != null))) + '）',
        '产能利用率 ' + (D.der.util[me] == null ? '—' : (D.der.util[me] * 100).toFixed(0) + '%'),
        '当前名次 ' + rankOf('cum')
      ],
      decide: priceRows.slice(0, 6).map((r) => r.t + ' ' + n(r.me) + '（全场 ' + n(r.lo) + '–' + n(r.hi) + '）')
        .concat(['产量 ' + n(sv('qty', me)) + ' 千单位', '短贷 ' + n(sv('loan', me)) + ' 千欧元']),
      result: [
        '净利润 ' + n(est) + ' 千欧元',
        '名次 ' + (rankOf('cum') || '—'),
        '累计收益 ' + n(sv('cum', me)),
        '毛利率 ' + (sv('gm', me) == null ? '—' : sv('gm', me).toFixed(1) + '%'),
        '库存 ' + n(sv('inv', me), 1) + ' · 缺货 ' + n(sv('unmet', me), 1)
      ],
      gap: [
        (j.est && j.est.profit != null && est != null)
          ? '当时预估 ' + n(j.est.profit) + ' → 实际 ' + n(est) + '（偏差 ' + (est - j.est.profit >= 0 ? '+' : '') + n(est - j.est.profit) + '）'
          : '这一回合当时没有填预估',
        top ? '最大问题：' + top.title : '没有触发诊断规则',
        '与第一 ' + (D.raw.cum ? (function () {
          const arr = d.teams.filter((t) => D.raw.cum[t] != null).sort((a, b) => D.raw.cum[b] - D.raw.cum[a]);
          return arr[0] + '（' + n(D.raw.cum[arr[0]] - D.raw.cum[me]) + ' 千欧元）';
        })() : '—')
      ],
      next: top ? [top.act] : ['维持现行策略，下轮继续盯对手价格与份额']
    };
  }

  /** 数据草稿：首次进入该回合时自动填一份，用户直接改 */
  function noteDraft(d, F) {
    const k = F;
    void k;
    const facts = noteFacts(d);
    const top = runDiag(d, d.me).found[0];
    const util = runDiag ? null : null;
    void util;
    const D = diagData(d);
    const u = D.der.util[d.me];
    const assumeLine = (u != null && u < 0.95)
      ? '据数据反推：' + (facts.assume[0] || '') + '，当时判断这一定价能带来足够需求；若不成立，下轮产能利用率仍会低于 95%。'
      : '据数据反推：' + (facts.assume[0] || '') + '，当时判断需求能撑住现有产能；若下轮出现缺货，说明产能已经不够。';
    return {
      assume: assumeLine,
      decide: facts.decide.slice(0, 4).join('；') + '。',
      result: facts.result.slice(0, 4).join('；') + '。',
      gap: facts.gap.slice(0, 2).join('；') + '。',
      next: top ? top.act : '维持现行策略。'
    };
  }

  let recTimer = null;
  function stampSave() {
    const box = $('#rec-note .saved');
    if (box) {
      const t = new Date();
      box.textContent = '已保存 ' + t.toTimeString().slice(0, 8);
    }
  }

  /** 决策快照矩阵：每项决策 × 每支队伍（供逐队对比） */
  function snapshotMatrix(d) {
    const rows = [];
    const add = (label, group, vals, dp, short) => {
      if (!vals) return;
      const any = d.teams.some((t) => vals[t] != null);
      if (!any) return;
      rows.push({ label: label, short: short || label, group: group, values: vals, dp: dp == null ? 0 : dp });
    };
    d.metrics.forEach((m) => {
      if (!/每单位价格/.test((m.group || '') + ' ' + (m.section || ''))) return;
      const prod = (m.section || '').split('/').pop().trim();
      add(prod + ' · ' + m.label, '价格 · 产品×市场（每个格子单独报价）', m.values, 0);
    });
    add('广告（全公司合计）', '营销与质量 · 公司级（平台只给合计）', seriesFrom(d, { labels: ['广告'], scope: 'all', g: '概要' }), 0, '广告');
    add('客户关怀（全公司合计）', '营销与质量 · 公司级（平台只给合计）', seriesFrom(d, { labels: ['客户关怀'], scope: 'all', g: '概要' }), 0, '客户关怀');
    add('质量管理（全公司合计）', '营销与质量 · 公司级（平台只给合计）', seriesFrom(d, { labels: ['质量管理'], scope: 'all', g: '概要' }), 0, '质量管理');
    add('生产规模（4 格合计）', '生产 · 2 产区 × 2 产品', seriesFrom(d, { labels: ['生产规模'], scope: 'all', agg: 'sum' }), 0, '生产规模');
    add('换班班数（产量推出来的，满产＝3 班）', '生产 · 2 产区 × 2 产品', seriesFrom(d, { labels: ['换班班数'], scope: 'all', agg: 'avg' }), 2, '换班班数');

    /* 库存与交付：库存高＋缺货 0＝压货；库存 0＋缺货高＝供不上 */
    const invM = seriesFrom(d, { labels: ['期末库存'], scope: 'all', agg: 'sum', g: '市场报告' });
    const unmetM = seriesFrom(d, { labels: ['未满足需求'], scope: 'all', agg: 'sum', g: '物流报告' });
    const fgM = seriesFrom(d, { labels: ['成品库存'], scope: 'all', agg: 'sum', g: '资产负债表' });
    const prodM = seriesFrom(d, { labels: ['生产规模'], scope: 'all', agg: 'sum' });
    const invRate = {};
    d.teams.forEach((t) => {
      invRate[t] = (invM && prodM && prodM[t]) ? ((invM[t] || 0) / prodM[t]) * 100 : null;
    });
    add('期末库存（千单位）', '库存与交付', invM, 1, '库存');
    add('库存占产量 %', '库存与交付', invRate, 1, '库存率');
    add('成品库存（千欧元）', '库存与交付', fgM, 0, '成品库存');
    add('未满足需求（千单位）', '库存与交付', unmetM, 1, '缺货');
    add('短期贷款（公司合计）', '资金 · 公司级', seriesFrom(d, { labels: ['短期贷款'], scope: 'all', g: '概要' }), 0, '短期贷款');
    add('长期贷款（公司合计）', '资金 · 公司级', seriesFrom(d, { labels: ['长期贷款'], scope: 'all', g: '资产负债表' }), 0, '长期贷款');
    add('现金及等价物（公司合计）', '资金 · 公司级', seriesFrom(d, { labels: ['现金及现金等价物'], scope: 'all', g: '概要' }), 0, '现金');
    return rows;
  }

  /** 一句话摘要：价格/广告/产能/资金 我方各在什么位置 */
  function snapshotSummary(d, rows) {
    const me = d.me;
    const teams = d.teams;
    const n = teams.length;
    const rankOf = (r, asc) => {
      const arr = teams.filter((t) => r.values[t] != null).sort((a, b) => asc ? r.values[a] - r.values[b] : r.values[b] - r.values[a]);
      return { pos: arr.indexOf(me) + 1, of: arr.length, top: arr[0], bottom: arr[arr.length - 1] };
    };
    const parts = [];
    const p = rows.filter((r) => r.group === '价格');
    if (p.length) {
      const lower = p.filter((r) => rankOf(r, true).pos <= Math.ceil(n / 3)).length;
      const cheapest = p.map((r) => r.values[p[0] ? r.label : '']);
      const rk = rankOf(p[0], true);
      parts.push('<span class="k">价格</span>' + p.length + ' 个报价里我 <b>' + lower + '</b> 个位于全场最低 1/3（' + (p[0] ? p[0].label : '') + ' 第 ' + rk.pos + '/' + rk.of + ' 低）');
    }
    const ad = rows.find((r) => r.short === '广告');
    if (ad) { const rk = rankOf(ad, false); parts.push('<span class="k">广告（全公司合计）</span>第 <b>' + rk.pos + '/' + rk.of + '</b>'); }
    const pr = rows.find((r) => r.short === '生产规模');
    if (pr) { const rk = rankOf(pr, false); parts.push('<span class="k">产能</span>第 <b>' + rk.pos + '/' + rk.of + '</b>' + (rk.pos === 1 ? '' : '，第一是 ' + rk.top)); }
    const cash = rows.find((r) => r.short === '现金');
    if (cash) { const rk = rankOf(cash, false); parts.push('<span class="k">现金</span>第 <b>' + rk.pos + '/' + rk.of + '</b>'); }
    return parts.join(' · ');
  }

  function renderSnapshotMatrix(d) {
    const wrap = $('#rec-snapshot');
    if (!wrap) return;
    const me = d.me || '';
    const teams = d.teams;
    const rows = snapshotMatrix(d);
    if (!rows.length) {
      wrap.innerHTML = '<div class="empty"><b>本回合没有可提取的决策</b><div>用平台「下载到Excel」导出后拖进来即可</div></div>';
      const sum = $('#snap-sum'); if (sum) sum.textContent = '';
      return;
    }
    const mode = S.snapMode || 'diff';
    const sum = $('#snap-sum');
    if (sum) {
      const hint = mode === 'diff' ? ' <span class="k">（＋＝对手比我高，−＝比我低，＝相同；绿底＝我的列）</span>'
        : mode === 'abs' ? ' <span class="k">（颜色越亮＝该行数值越高）</span>'
          : ' <span class="k">（位次＝该项从高到低的名次）</span>';
      sum.innerHTML = snapshotSummary(d, rows) + hint +
        '<div class="snap-legend">口径：<b>价格</b>＝产品×市场，6 个格子各自报价；' +
        '<b>广告 / 客户关怀 / 质量管理</b>＝全公司合计（决策页填 6 格，结果表只汇总成一个数，拆不到市场）；' +
        '<b>生产规模</b>＝2 产区 × 2 产品 4 格合计；<b>换班班数</b>＝由产量自动分配（满产＝3 班，不能直接设）；' +
        '<b>库存</b>＝期末库存＋库存占产量＋成品库存金额＋未满足需求（库存高且缺货为 0＝压货，反之＝供不上）；' +
        '<b>贷款 / 现金</b>＝公司合计。</div>';
    }
    let html = '<table class="dt snap"><thead><tr><th>决策项</th>' +
      teams.map((t) => '<th class="' + (t === me ? 'meh' : '') + '">' + esc(t) + (t === me ? ' ★' : '') + '</th>').join('') +
      '</tr></thead><tbody>';
    let group = '';
    rows.forEach((r) => {
      if (r.group !== group) {
        group = r.group;
        html += '<tr class="axis"><td colspan="' + (teams.length + 1) + '">' + esc(group) + '</td></tr>';
      }
      const arr = teams.map((t) => r.values[t]).filter((v) => v != null);
      const med = median(arr);
      const min = Math.min.apply(null, arr), max = Math.max.apply(null, arr);
      const sortedDesc = arr.slice().sort((a, b) => b - a);
      const mine = r.values[me];
      html += '<tr><td>' + esc(r.label) + (med == null ? '' : ' <span class="pill">中位 ' + fmt(med, r.dp) + '</span>') + '</td>';
      teams.forEach((t) => {
        const v = r.values[t];
        let txt = '—', bg = '', cls = '';
        if (v != null) {
          if (mode === 'abs') {
            txt = fmt(v, r.dp);
            const p = (max > min) ? (v - min) / (max - min) : 0.5;
            bg = 'rgba(34,211,238,' + (0.03 + 0.20 * p).toFixed(3) + ')';
          } else if (mode === 'rank') {
            txt = sortedDesc.indexOf(v) + 1;
          } else {
            if (mine == null) { txt = '—'; }
            else {
              const dv = v - mine;
              if (Math.abs(dv) < Math.pow(10, -r.dp) / 2) { txt = '＝'; cls = 'eq'; }
              else { txt = (dv > 0 ? '+' : '') + fmt(dv, r.dp); cls = dv > 0 ? 'up' : 'dn'; bg = dv > 0 ? 'rgba(59,130,246,.10)' : 'rgba(248,113,113,.10)'; }
            }
          }
        }
        html += '<td class="' + cls + (t === me ? ' meh' : '') + '" style="background:' + (bg || 'transparent') + '">' + txt + '</td>';
      });
      html += '</tr>';
    });
    html += '</tbody></table>';
    wrap.innerHTML = html;
  }

  function renderRecord() {
    const d = ds();
    if (!d) return empty();
    const me = d.me || '';
    const j = entryOf(d, true);
    const c = recCtx(d);

    const state = {};
    REC_CHECKS.forEach((rc) => {
      const auto = autoCheck(rc.id, d, c, j);
      const manual = j.checks[rc.id];
      state[rc.id] = {
        on: (manual === true) || (manual === undefined && auto === true),
        manual: manual !== undefined,
        auto: auto
      };
    });
    const done = REC_CHECKS.filter((rc) => state[rc.id].on).length;
    const nextName = nextRoundLabel(d.round);

    /* 顶栏 */
    const rounds = orderedSets();
    const filled = rounds.filter((s) => {
      const e = JOURNAL[s.round] || {};
      const cc = recCtx(s);
      let n = 0;
      REC_CHECKS.forEach((rc) => {
        const m = e.checks && e.checks[rc.id];
        const a = autoCheck(rc.id, s, cc, e);
        if ((m === true) || (m === undefined && a === true)) n++;
      });
      return n >= 6;
    }).length;
    $('#rec-top').innerHTML =
      '<div class="ttl" id="rec-ttl">已结算 <b>' + esc(d.round) + '</b>' +
      (nextName ? ' <span style="color:var(--txt3)">→</span> 正在决策 <b>' + esc(nextName) + '</b>' : '') +
      (done >= 8 ? ' <span style="color:var(--ok)">· 已完整存档</span>' : '') + '</div>' +
      '<div class="meta">已载入 ' + rounds.length + ' 个回合 · 其中 ' + filled + ' 个存档完整</div>' +
      '<div class="rec-who">记录人<input type="text" id="rec-by" value="' + esc(j.meta.by || '') + '" placeholder="姓名">' +
      '<span>收录 ' + esc(j.meta.at || '未记录') + '</span></div>' +
      '<div class="acts">' +
      '<button class="btn ghost" id="rec-export">导出存档</button>' +
      '<button class="btn ghost" id="rec-import">导入存档</button>' +
      '<button class="btn primary" id="rec-report">导出复盘报告</button>' +
      '</div>';

    const byInp = $('#rec-by');
    if (byInp) {
      byInp.addEventListener('change', () => {
        j.meta.by = byInp.value.trim();
        if (!j.meta.at) j.meta.at = new Date().toLocaleString('zh-CN', { hour12: false });
        saveJournal();
        renderRecord();
      });
    }

    /* 决策快照 · 逐队对比矩阵 */
    renderSnapshotMatrix(d);
    const segBox = $('#snap-mode');
    if (segBox && !segBox.dataset.ready) {
      segBox.dataset.ready = '1';
      segBox.querySelectorAll('button').forEach((b) => {
        b.classList.toggle('on', b.getAttribute('data-m') === (S.snapMode || 'diff'));
        b.addEventListener('click', () => {
          S.snapMode = b.getAttribute('data-m');
          try { localStorage.setItem('cesim-viz-snapmode', S.snapMode); } catch (e) {}
          segBox.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
          renderSnapshotMatrix(ds());
        });
      });
    }

    /* 5 行复盘：每行给定义 + 可引用事实 + 首次自动填草稿 */
    const NF = noteFacts(d);
    if (!j.draftAt) {
      const dr = noteDraft(d, j);
      REC_NOTE_FIELDS.forEach((f) => { if (!j.note[f.k] || !String(j.note[f.k]).trim()) j.note[f.k] = dr[f.k] || ''; });
      j.draftAt = new Date().toISOString();
      saveJournal();
    }
    $('#rec-note').innerHTML = REC_NOTE_FIELDS.map((f) => {
      const val = j.note[f.k] || '';
      const facts = (NF[f.k] || []).filter(Boolean);
      return '<div class="nf">' +
        '<div class="nf-head"><span class="nf-no">' + f.no + '</span><span class="nf-name">' + f.name + '</span>' +
        '<span class="nf-rule">' + esc(f.rule) + '</span></div>' +
        (facts.length ? '<div class="nf-facts">' + facts.map((x) => '<span class="nf-fact">' + esc(x) + '</span>').join('') + '</div>' : '') +
        '<textarea data-note="' + f.k + '" placeholder="' + esc(f.bad) + '">' + esc(val) + '</textarea>' +
        '</div>';
    }).join('') + '<div class="saved"></div>' +
      '<button class="mini" id="rec-refill" style="margin-top:6px">用本回合数据重填草稿</button>';

    const refill = $('#rec-refill');
    if (refill) {
      refill.addEventListener('click', () => {
        if (!confirm('会用本回合数据重写这 5 行草稿，确定？')) return;
        const dr = noteDraft(d, j);
        REC_NOTE_FIELDS.forEach((f) => { j.note[f.k] = dr[f.k] || ''; });
        j.draftAt = new Date().toISOString();
        saveJournal();
        renderRecord();
      });
    }

    $('#rec-note').querySelectorAll('textarea').forEach((ta) => {
      ta.addEventListener('input', () => {
        const k = ta.getAttribute('data-note');
        j.note[k] = ta.value;
        if (!j.meta.at) j.meta.at = new Date().toLocaleString('zh-CN', { hour12: false });
        clearTimeout(recTimer);
        recTimer = setTimeout(() => { saveJournal(); stampSave(); }, 400);
      });
    });

    /* 预估 vs 实际 —— 预估挂在「下一回合」上：拿 N 的数据做 N+1 的决策 */
    const jNext = nextName ? entryOf({ round: nextName }, true) : null;
    const estNext = (jNext && jNext.est && jNext.est.profit != null) ? jNext.est.profit : null;
    const actCur = (function () {
      const m = findMetric(d, K.profit) || findMetric(d, ['本回合利润', '净利润']);
      return m && m.values[me] != null ? m.values[me] : null;
    })();
    const estCur = (j.est && j.est.profit != null) ? j.est.profit : null;
    const devCur = (actCur != null && estCur != null) ? actCur - estCur : null;

    $('#rec-est').innerHTML =
      '<div class="est-line">' +
      (nextName ? '<b>' + esc(nextName) + '</b> 预估净利润' : '下一回合预估净利润') +
      '<input type="number" step="1" id="rec-est-in" value="' + (estNext == null ? '' : estNext) + '" placeholder="提交前填">' +
      '<span>千欧元</span>' +
      '<span class="est-hint">提交前填进去，等下一份 Excel 回来就能自动对账</span>' +
      '</div>' +
      '<div class="est-line sub">' +
      '<b>' + esc(d.round) + '</b>（已结算）：实际 <b>' + (actCur == null ? '—' : fmt(actCur, 0)) + '</b>' +
      (estCur == null
        ? ' · 当时没填预估，这条对账断了'
        : ' · 当时预估 <b>' + fmt(estCur, 0) + '</b> · 偏差 <b class="' + (devCur >= 0 ? 'up' : 'dn') + '">' +
          (devCur >= 0 ? '+' : '') + fmt(devCur, 0) + '</b>') +
      '</div>';

    const estIn = $('#rec-est-in');
    if (estIn) {
      estIn.addEventListener('change', () => {
        const v = parseFloat(estIn.value);
        const holder = jNext || j;
        holder.est.profit = isFinite(v) ? v : null;
        if (!j.meta.at) j.meta.at = new Date().toLocaleString('zh-CN', { hour12: false });
        saveJournal();
        renderRecord();
      });
    }

    /* 跨回合表 */
    const rows = orderedSets().map((s) => {
      const e = JOURNAL[s.round] || {};
      const cc = recCtx(s);
      let n = 0;
      REC_CHECKS.forEach((rc) => {
        const m = e.checks && e.checks[rc.id];
        const a = autoCheck(rc.id, s, cc, e);
        if ((m === true) || (m === undefined && a === true)) n++;
      });
      const cum = findMetric(s, K.cum);
      const profit = findMetric(s, K.profit);
      const cashM = seriesFrom(s, { labels: ['现金及现金等价物'], scope: 'all', g: '概要' });
      const loanM = seriesFrom(s, { labels: ['短期贷款'], scope: 'all', g: '概要' });
      const rankObj = cum ? cum.values : null;
      const rank = rankObj ? rankPos(rankObj, me, false).pos : null;
      const estV = (e.est && e.est.profit != null) ? e.est.profit : null;
      const actV = profit && profit.values[me] != null ? profit.values[me] : null;
      const dv = (estV != null && actV != null) ? actV - estV : null;
      return '<tr' + (s.round === d.round ? ' class="me"' : '') + '>' +
        '<td>' + esc(s.round) + '</td>' +
        '<td>' + (rankObj ? rank : '—') + '</td>' +
        '<td>' + (cum && cum.values[me] != null ? fmt(cum.values[me], 0) : '—') + '</td>' +
        '<td>' + (actV == null ? '—' : fmt(actV, 0)) + '</td>' +
        '<td>' + (estV == null ? '—' : fmt(estV, 0)) + '</td>' +
        '<td>' + (dv == null ? '—' : (dv >= 0 ? '+' : '') + fmt(dv, 0)) + '</td>' +
        '<td>' + (cashM && cashM[me] != null ? fmtShort(cashM[me]) : '—') + '</td>' +
        '<td>' + (loanM && loanM[me] != null ? fmtShort(loanM[me]) : '—') + '</td>' +
        '<td>' + n + '/8</td></tr>';
    }).join('');
    const hist = $('#rec-history');
    if (hist) {
      hist.innerHTML = '<table class="dt"><thead><tr><th>已结算回合</th><th>名次</th><th>累计收益</th><th>实际净利</th><th>当时预估</th><th>偏差</th><th>现金</th><th>短贷</th><th>存档</th></tr></thead><tbody>' + rows + '</tbody></table>';
    }

    /* 按钮 */
    const bind = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
    bind('rec-export', exportArchive);
    bind('rec-import', importArchive);
    bind('rec-report', exportReport);

    /* AI 记录官面板 */
    renderAiPanel(d, j);
  }

  /* =========================================================
     AI 记录官：把事实包交给大模型，产出符合记录官职责的 5 行记录
     —— 无 Key 时用内置规则出草稿，保证离线也能用
     ========================================================= */

  const AI_KEY = 'cesim-viz-ai-v1';
  const AI_PROVIDERS = {
    deepseek: { name: 'DeepSeek', url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-chat' },
    moonshot: { name: '月之暗面 Kimi', url: 'https://api.moonshot.cn/v1/chat/completions', model: 'moonshot-v1-8k' },
    dashscope: { name: '通义千问', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', model: 'qwen-plus' },
    siliconflow: { name: 'SiliconFlow', url: 'https://api.siliconflow.cn/v1/chat/completions', model: 'deepseek-ai/DeepSeek-V3' },
    custom: { name: '自定义（OpenAI 兼容）', url: '', model: '' }
  };
  let AICFG = { provider: 'deepseek', model: 'deepseek-chat', key: '' };

  function loadAI() {
    try {
      const raw = localStorage.getItem(AI_KEY);
      if (raw) AICFG = Object.assign(AICFG, JSON.parse(raw) || {});
    } catch (e) { /* ignore */ }
  }
  function saveAI() {
    try { localStorage.setItem(AI_KEY, JSON.stringify(AICFG)); } catch (e) { /* ignore */ }
  }

  /** 重复跑一遍诊断规则（与行动台同一套），供 AI 的"事实包"使用 */
  function runDiag(d, me) {
    const D = diagData(d);
    const base = (k) => (D.raw[k] ? median(D.teams.map((x) => D.raw[k][x]).filter((v) => v != null)) : null);
    const c = {
      d: d, t: me, teams: D.teams, raw: D.raw, der: D.der,
      med: (k) => (D.der[k] ? median(D.teams.map((x) => D.der[k][x]).filter((v) => v != null)) : base(k))
    };
    const found = [], ok = [];
    DIAG_RULES.forEach((r) => {
      const has = (r.needs || []).every((k) => D.raw[k] && D.raw[k][me] != null);
      if (!has) return;
      let f = null;
      try { f = r.run(c); } catch (e) { return; }
      if (f && f.na) return;
      if (f) found.push(f); else ok.push(r.name);
    });
    const order = { '高': 0, '中': 1, '低': 2 };
    found.sort((a, b) => (order[a.sev] - order[b.sev]) || ((b.impact || 0) - (a.impact || 0)));
    return { found: found, ok: ok };
  }

  /** 事实包：AI 只许用这些数字，不许编 */
  function buildFacts(d, j) {
    const me = d.me;
    const D = diagData(d);
    const teams = d.teams;
    const num = (v) => (v == null || !isFinite(v) ? null : Math.round(v * 100) / 100);
    const med = (k) => {
      if (!D.raw[k]) return null;
      return num(median(teams.map((t) => D.raw[k][t]).filter((v) => v != null)));
    };
    const mine = (k) => (D.raw[k] ? num(D.raw[k][me]) : null);
    const der = (k) => (D.der[k] ? num(D.der[k][me]) : null);

    const cumList = D.raw.cum ? teams.filter((t) => D.raw.cum[t] != null).sort((a, b) => D.raw.cum[b] - D.raw.cum[a]) : [];
    const rank = cumList.indexOf(me) + 1;
    const leader = cumList[0];

    const dg = runDiag(d, me);

    const keys = ['cum', 'rev', 'profit', 'gm', 'opm', 'npm', 'cash', 'loan', 'netCash',
      'inv', 'unmet', 'share', 'qty', 'dep', 'inte', 'eff', 'ad', 'care', 'qual'];
    const keyBlock = {}, medBlock = {};
    keys.forEach((k) => { keyBlock[k] = mine(k); medBlock[k] = med(k); });

    const snap = snapshotOf(d).map((r) => ({ 项: r.label, 我方: num(r.me), 全场中位: num(r.med), 位次: r.pos + '/' + r.n }));

    return {
      round: d.round, me: me, teams: teams.length,
      rank: { pos: rank || null, of: cumList.length, leader: leader || null, leaderCum: leader ? num(D.raw.cum[leader]) : null },
      mine: keyBlock,
      median: medBlock,
      derived: { 产能利用率: der('util'), 折旧率: der('depRate'), 库存占产量: der('invRate'), 单位均价: der('unitPrice'), 价格名次: der('priceRank') },
      unit: '金额单位＝千欧元；产量＝千单位；比率＝%',
      decisions: snap,
      findings: dg.found.map((f) => ({ 级别: f.sev, 问题: f.title, 证据: f.ev, 动作: f.act, 量级: f.imp })),
      threats: (function () {
        try {
          return buildProfiles(d).slice(0, 3).map((p) => ({
            队: p.team, 打法: p.tags.map((x) => x[0]).join('/'), 份额: p.share, 现金: p.cash, 预判: p.predict, 威胁: p.threat
          }));
        } catch (e) { return []; }
      })(),
      passed: dg.ok,
      prevRecord: j && j.note && Object.keys(j.note).length ? j.note : null,
      prevEst: j && j.est && j.est.profit != null ? j.est.profit : null
    };
  }

  const AI_SYSTEM = [
    '你是 CESIM（尖烽时刻）商业模拟赛中「{ME}」队的记录官。',
    '注意：材料是「已结算回合」的结果；队伍现在要做的是下一回合的决策。复盘写已结算回合，动作写下回合。',
    '你的产出不是作文，是一份可追溯、可复盘的回合记录，供下一轮决策和决赛答辩使用。',
    '',
    '硬规则：',
    '1. 只能使用材料里给出的数字，一个都不许编造。材料里没有的，写「未记录」。',
    '2. 每段都要落到具体数字（我方的、中位的、或与第一名的差）。',
    '3. 判断必须可证伪：写「我判断 X，因为 Y，若 Z 则说明判断错了」；禁止「继续努力」「加强管理」这类空话。',
    '4. 如果材料里没有队伍事先写下的假设，写「据数据反推：」，明示这是推断而非当时的真实想法。',
    '5. 只输出 JSON 对象，不要解释、不要 markdown 代码块。'
  ].join('\n');

  function factsPrompt(d, F) {
    return [
      '【赛制】SimFirm：2 个产品（止痛药Pylenol / 抗氧化剂Revitalox）× 3 个市场（芬兰 / 美国 / 法国），决策页为 需求 / 生产 / 销售 / 物流 / 财务。',
      '【已结算回合】' + F.round + '，共 ' + F.teams + ' 队，我方「' + F.me + '」。队伍正在为下一回合做决策。',
      '',
      '【事实包 JSON】',
      JSON.stringify(F, null, 1),
      '',
      '【输出结构】严格是这个 JSON：',
      '{',
      ' "assume": "赛前判断，≤80字，必须可证伪",',
      ' "decide": "本轮实际决策，≤80字，写价格/产量/营销/融资的关键值",',
      ' "result": "实际结果，≤80字，带我方数字与位次",',
      ' "gap": "偏差与归因，≤80字，必须引用 findings 或预估偏差",',
      ' "next": "下轮动作，≤80字，具体到决策页和数值",',
      ' "opponents": "对手动向一句话，≤50字",',
      ' "risk": "最大风险一句话，≤50字",',
      ' "confidence": 0到100的整数，表示你对这份记录的把握',
      '}'
    ].join('\n');
  }

  async function callAI(cfg, system, user) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    try {
      const r = await fetch(cfg.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.key },
        body: JSON.stringify({
          model: cfg.model,
          temperature: 0.4,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          response_format: { type: 'json_object' }
        }),
        signal: ctrl.signal
      });
      const txt = await r.text();
      if (!r.ok) {
        let msg = 'HTTP ' + r.status;
        try { const o = JSON.parse(txt); msg += ' · ' + ((o.error && (o.error.message || o.error)) || txt.slice(0, 160)); }
        catch (e) { msg += ' · ' + txt.slice(0, 160); }
        throw new Error(msg);
      }
      const o = JSON.parse(txt);
      const content = o.choices && o.choices[0] && o.choices[0].message && o.choices[0].message.content;
      if (!content) throw new Error('返回里没有 content');
      return parseJsonLoose(content);
    } finally {
      clearTimeout(timer);
    }
  }

  function parseJsonLoose(s) {
    let t = String(s).trim();
    t = t.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    const i = t.indexOf('{'), j = t.lastIndexOf('}');
    if (i >= 0 && j > i) t = t.slice(i, j + 1);
    return JSON.parse(t);
  }

  /** 无 Key 时的内置草稿：纯规则，不联网 */
  function localDraft(d, F, j) {
    const k = F.mine, m = F.median, rk = F.rank;
    const px = F.decisions.filter((x) => /·/.test(x.项));
    const cheap = px.filter((x) => x.位次 && parseInt(x.位次) <= 4).length;
    const f = F.findings[0];

    const assume = cheap >= 2
      ? '据数据反推：判断价格弹性够用，用低于中位的定价换份额，需求能吸收新增产能。'
      : '据数据反推：判断靠交付与质量守住份额，不打价格战，优先保利润率。';

    const decide = '价格 ' + (px[0] ? px[0].我方 + '（中位 ' + px[0].全场中位 + '）' : '未记录') +
      '，广告 ' + (k.ad != null ? k.ad : (m.ad != null ? '中位' + m.ad : '未记录')) +
      '，产量 ' + (k.qty != null ? k.qty + ' 千单位' : '未记录') +
      '，短贷 ' + (k.loan != null ? k.loan : '未记录') + ' 千欧元。';

    const result = '净利润 ' + (k.profit == null ? '未记录' : k.profit + ' 千欧元') +
      '，名次 ' + (rk.pos || '—') + '/' + (rk.of || F.teams) +
      '，累计收益 ' + (k.cum == null ? '未记录' : k.cum) +
      '，毛利率 ' + (k.gm == null ? '—' : k.gm.toFixed(1) + '%') +
      '，产能利用率 ' + (F.derived.产能利用率 == null ? '—' : (F.derived.产能利用率 * 100).toFixed(0) + '%') + '。';

    let gap = '未发现明显偏差。';
    if (F.prevEst != null && k.profit != null) {
      const dv = k.profit - F.prevEst;
      gap = '预估 ' + F.prevEst + ' → 实际 ' + k.profit + '，偏差 ' + (dv >= 0 ? '+' : '') + dv + '。';
    }
    if (f) gap += '最大问题：' + f.问题 + '（' + f.证据[0].replace(/<[^>]+>/g, '') + '）。';

    const next = f ? f.动作.replace(/^生产页：/, '生产页：').replace(/。$/, '。') : '维持现行策略，下轮继续观察对手价格与份额。';

    return {
      assume: assume, decide: decide, result: result, gap: gap, next: next,
      opponents: '前一名 ' + (rk.leader || '—') + '，累计收益 ' + (rk.leaderCum == null ? '—' : rk.leaderCum) + '。',
      risk: F.derived.产能利用率 != null && F.derived.产能利用率 < 0.95
        ? '产能利用率仅 ' + (F.derived.产能利用率 * 100).toFixed(0) + '%，折旧已发生但没产出。'
        : (k.cash != null && k.cash < (m.cash || 0) * 0.5 ? '现金垫子偏薄，注意融资成本。' : '暂无突出风险。'),
      confidence: 45,
      _local: true
    };
  }

  function aiFill(d, j, res, local) {
    ['assume', 'decide', 'result', 'gap', 'next'].forEach((kk) => {
      if (res[kk]) j.note[kk] = String(res[kk]).trim();
    });
    if (!j.meta.at) j.meta.at = new Date().toLocaleString('zh-CN', { hour12: false });
    j.ai = { at: new Date().toISOString(), local: !!local, opponents: res.opponents || '', risk: res.risk || '', confidence: res.confidence };
    saveJournal();
    renderRecord();
  }

  function aiStatus(html, cls) {
    const el = $('#ai-out');
    if (!el) return;
    const old = el.querySelector('.st');
    if (old) { old.className = 'st ' + (cls || ''); old.innerHTML = html; }
  }

  function renderAiPanel(d, j) {
    const sel = $('#ai-provider');
    if (!sel) return;
    if (!sel.dataset.ready) {
      sel.innerHTML = Object.keys(AI_PROVIDERS).map((k) =>
        '<option value="' + k + '">' + AI_PROVIDERS[k].name + '</option>').join('');
      sel.value = AICFG.provider || 'deepseek';
      $('#ai-model').value = AICFG.model || AI_PROVIDERS[sel.value].model || '';
      $('#ai-key').value = AICFG.key || '';
      sel.dataset.ready = '1';

      sel.addEventListener('change', () => {
        const p = AI_PROVIDERS[sel.value];
        AICFG.provider = sel.value;
        if (p.model) { AICFG.model = p.model; $('#ai-model').value = p.model; }
        saveAI();
      });
      $('#ai-model').addEventListener('change', () => { AICFG.model = $('#ai-model').value.trim(); saveAI(); });
      $('#ai-key').addEventListener('change', () => { AICFG.key = $('#ai-key').value.trim(); saveAI(); });

      $('#ai-copy').addEventListener('click', async () => {
        const dt = ds();
        if (!dt) return;
        const F = buildFacts(dt, entryOf(dt, true));
        const txt = AI_SYSTEM.replace('{ME}', F.me) + '\n\n' + factsPrompt(dt, F);
        try {
          await navigator.clipboard.writeText(txt);
          aiStatus('提示词已复制（' + txt.length + ' 字）。粘到任意聊天窗口，把返回的 JSON 贴回下方 5 行复盘即可。', 'ok');
        } catch (e) {
          aiStatus('复制失败，请手动复制：' + e.message, 'err');
        }
      });

      $('#ai-gen').addEventListener('click', async () => {
        const dt = ds();
        if (!dt) return;
        const jj = entryOf(dt, true);
        const F = buildFacts(dt, jj);
        const p = AI_PROVIDERS[AICFG.provider] || AI_PROVIDERS.deepseek;
        const url = AICFG.url || p.url;
        const key = (AICFG.key || '').trim();

        if (!key) {
          const draft = localDraft(dt, F, jj);
          aiFill(dt, jj, draft, true);
          aiStatus('未填 API Key，已用<b>内置规则</b>生成草稿（不联网，confidence 45）。填 Key 后可让模型改写。', 'ok');
          return;
        }
        if (!url || !AICFG.model) { aiStatus('请先填写接口地址与模型名', 'err'); return; }

        const btn = $('#ai-gen');
        btn.disabled = true; btn.textContent = '生成中…';
        aiStatus('正在请求 ' + (p.name || url) + ' …', '');
        try {
          const res = await callAI({ url: url, model: AICFG.model, key: key }, AI_SYSTEM.replace('{ME}', F.me), factsPrompt(dt, F));
          btn.disabled = false; btn.textContent = '生成本轮记录';
          aiFill(dt, jj, res, false);
          aiStatus('已写入 5 行复盘（confidence ' + (res.confidence == null ? '—' : res.confidence) + '）。<b>请人工核对数字再提交</b>。', 'ok');
        } catch (e) {
          btn.disabled = false; btn.textContent = '生成本轮记录';
          const m = e.message || String(e);
          aiStatus('调用失败：' + m + (/\bFailed to fetch\b/.test(m) ? '（可能是跨域被拦，换个服务商或改用「复制提示词」）' : ''), 'err');
        }
      });
    }

    // 输出区：上次 AI 结果 + 提示
    const out = $('#ai-out');
    if (out && !out.dataset.init) {
      out.dataset.init = '1';
      out.innerHTML = '<div class="st">未生成。点「生成本轮记录」：有 Key 走模型，没 Key 走内置规则；也可「复制提示词」到任意聊天窗口。</div>';
    }
    const ai = j && j.ai;
    if (out && ai && !out.querySelector('.line')) {
      const rows = [
        ['对手动向', ai.opponents],
        ['最大风险', ai.risk],
        ['置信度', ai.confidence == null ? '' : ai.confidence + ' / 100'],
        ['来源', (ai.local ? '内置规则' : '模型') + ' · ' + new Date(ai.at).toLocaleString('zh-CN', { hour12: false })]
      ];
      out.insertAdjacentHTML('beforeend', rows.filter((r) => r[1]).map((r) =>
        '<div class="line"><span class="k">' + r[0] + '</span><span class="v">' + esc(r[1]) + '</span></div>').join(''));
    }
  }

  /* ---------------- 存档导出 / 导入 ---------------- */
  function exportArchive() {
    const payload = {
      schema: 'cesim-viz-archive/1',
      exportedAt: new Date().toISOString(),
      rounds: S.sets,
      journal: JOURNAL,
      aliases: ALIASES
    };
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    download('cesim-存档_' + stamp + '.json', JSON.stringify(payload, null, 1), 'application/json');
  }

  function importArchive() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json';
    inp.onchange = async () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      try {
        const obj = JSON.parse(await f.text());
        if (obj.journal) {
          Object.keys(obj.journal).forEach((k) => {
            JOURNAL[k] = Object.assign({}, JOURNAL[k] || {}, obj.journal[k]);
            JOURNAL[k].checks = Object.assign({}, (JOURNAL[k].checks || {}), (obj.journal[k].checks || {}));
            JOURNAL[k].note = Object.assign({}, (JOURNAL[k].note || {}), (obj.journal[k].note || {}));
            JOURNAL[k].est = Object.assign({}, (JOURNAL[k].est || {}), (obj.journal[k].est || {}));
            JOURNAL[k].meta = Object.assign({}, (JOURNAL[k].meta || {}), (obj.journal[k].meta || {}));
          });
          saveJournal();
        }
        if (Array.isArray(obj.rounds) && obj.rounds.length) {
          addDatasets(obj.rounds.map(recanon), false);
        }
        alert('已导入 ' + Object.keys(obj.journal || {}).length + ' 个回合的记录' +
          (Array.isArray(obj.rounds) ? ' + ' + obj.rounds.length + ' 个回合数据' : ''));
        renderRecord();
      } catch (e) {
        alert('导入失败：' + e.message);
      }
    };
    inp.click();
  }

  function exportReport() {
    download('CESIM决策复盘报告.html', buildReportHtml(), 'text/html;charset=utf-8');
  }

  function buildReportHtml() {
    const me = (ds() || {}).me || '';
    const rounds = orderedSets();
    const esc2 = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    let html = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>决策复盘报告</title>' +
      '<style>body{font:14px/1.7 "Microsoft YaHei",sans-serif;max-width:900px;margin:36px auto;padding:0 22px;color:#1a1a1a}' +
      'h1{font-size:22px;border-bottom:2px solid #111;padding-bottom:8px}h2{font-size:17px;margin-top:30px;border-left:4px solid #0a84a8;padding-left:9px}' +
      'table{border-collapse:collapse;width:100%;margin:10px 0;font-size:13px}td,th{border:1px solid #ccc;padding:5px 8px;text-align:left}' +
      'th{background:#f3f5f7}.k{color:#666;width:96px}ul{padding-left:20px}li{margin:3px 0}@media print{body{margin:0}}</style></head><body>';
    html += '<h1>CESIM 决策复盘报告</h1><p>我方小组：<b>' + esc2(me) + '</b> · 回合数：' + rounds.length +
      ' · 生成时间：' + new Date().toLocaleString('zh-CN', { hour12: false }) + '</p>';

    rounds.forEach((s) => {
      const e = JOURNAL[s.round] || {};
      const cum = findMetric(s, K.cum), profit = findMetric(s, K.profit);
      html += '<h2>' + esc2(s.round) + '</h2><table>';
      html += '<tr><th class="k">累计收益</th><td>' + (cum && cum.values[me] != null ? fmt(cum.values[me], 0) + ' 千欧元' : '—') + '</td></tr>';
      html += '<tr><th>本回合净利润</th><td>' + (profit && profit.values[me] != null ? fmt(profit.values[me], 0) + ' 千欧元' : '—') + '</td></tr>';
      if (e.est && e.est.profit != null) {
        const dv = (profit && profit.values[me] != null) ? profit.values[me] - e.est.profit : null;
        html += '<tr><th>预估 vs 实际</th><td>' + fmt(e.est.profit, 0) + ' → ' +
          (dv == null ? '—' : (dv >= 0 ? '+' : '') + fmt(dv, 0)) + ' 千欧元</td></tr>';
      }
      REC_NOTE_FIELDS.forEach(([k, label]) => {
        const v = (e.note && e.note[k] || '').trim();
        if (v) html += '<tr><th>' + label + '</th><td>' + esc2(v).replace(/\n/g, '<br>') + '</td></tr>';
      });
      html += '</table>';
      try {
        const PP = buildProfiles(s).slice(0, 3);
        if (PP.length) {
          html += '<tr><th>对手动向</th><td>' + esc2(PP.map((p) =>
            p.team + '（' + p.tags.map((x) => x[0]).join('/') + '，威胁' + p.threat + '）：' + p.predict).join('；')) + '</td></tr>';
        }
      } catch (e) { /* ignore */ }
      const snap = snapshotOf(s);
      if (snap.length) {
        html += '<p style="font-size:13px;color:#555">决策快照：' +
          snap.slice(0, 8).map((r) => r.label + '=' + fmt(r.me, Math.abs(r.me) >= 100 ? 0 : 2)).join('、') + ' …</p>';
      }
    });
    html += '</body></html>';
    return html;
  }

  /* ---------------- 调试钩子 ---------------- */
  window.__CESIM_DEBUG__ = {
    parseCesimHtml: parseCesimHtml,
    workbookToDataset: workbookToDataset,
    fromJson: fromJson,
    addDatasets: addDatasets,
    bscCtx: bscCtx,
    snowCtx: snowCtx,
    elasticityRegression: elasticityRegression,
    solveLinear: solveLinear,
    seriesFrom: seriesFrom,
    elasticityData: elasticityData,
    buildReportHtml: buildReportHtml,
    buildFacts: buildFacts,
    buildProfiles: buildProfiles,
    localDraft: localDraft,
    factsPrompt: factsPrompt,
    journal: () => JOURNAL,
    BSC_DIMS: BSC_DIMS,
    state: S
  };
})();
