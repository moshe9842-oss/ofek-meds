/* Document scanner for "סריקת טופס חתום" (קרדקס תרופות - אופק).
 * Loaded lazily, only when the scan screen opens.
 * Corner detection and perspective warp use OpenCV.js 4.13.0 (vendor/opencv.js, self-hosted, loaded lazily).
 * Nothing is stored in the browser: all images live in memory / blob URLs and are released when the dialog closes.
 */
(function () {
  'use strict';

  var OPENCV_SRC = './vendor/opencv.js?v=4.13.0';
  var WORK_LONG = 2600;     // working copy of the photo (memory limit for iPhone)
  var DETECT_LONG = 800;    // detection runs on a small copy
  var OUT_LONG = 1700;      // scanned page, long side
  var JPEG_QUALITY = 0.72;
  var A4 = 210 / 297;

  var cvPromise = null;
  function loadOpenCv() {
    if (cvPromise) return cvPromise;
    cvPromise = new Promise(function (resolve, reject) {
      function ready() {
        var cv = window.cv;
        if (!cv) { reject(new Error('opencv missing')); return; }
        if (cv instanceof Promise) { cv.then(function (c) { window.cv = c; resolve({ cv: c }); }, reject); return; }
        if (cv.Mat) { resolve({ cv: cv }); return; }
        cv.onRuntimeInitialized = function () { resolve({ cv: window.cv }); };
      }
      if (window.cv) { ready(); return; }
      var s = document.createElement('script');
      s.src = OPENCV_SRC;
      s.async = true;
      s.onload = ready;
      s.onerror = function () { cvPromise = null; reject(new Error('לא ניתן לטעון את רכיב הסריקה.')); };
      document.head.appendChild(s);
    });
    return cvPromise;
  }

  function release(canvas) { if (canvas) { canvas.width = 0; canvas.height = 0; } }
  function makeCanvas(w, h) { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

  function loadBitmap(blob) {
    if (window.createImageBitmap) {
      return createImageBitmap(blob, { imageOrientation: 'from-image' }).catch(function () { return loadViaImg(blob); });
    }
    return loadViaImg(blob);
  }
  function loadViaImg(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('לא ניתן לקרוא את התמונה. נסו לצלם שוב או לבחור תמונת JPG או PNG.')); };
      img.src = url;
    });
  }

  // Decode a photo into a working canvas no larger than WORK_LONG on the long side.
  async function decode(blob) {
    var bmp = await loadBitmap(blob);
    var w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
    if (!w || !h) throw new Error('לא ניתן לקרוא את התמונה.');
    var scale = Math.min(1, WORK_LONG / Math.max(w, h));
    var c = makeCanvas(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    return c;
  }

  function insetRect(w, h) {
    var dx = w * 0.05, dy = h * 0.05;
    return [{ x: dx, y: dy }, { x: w - dx, y: dy }, { x: w - dx, y: h - dy }, { x: dx, y: h - dy }];
  }

  function orderCorners(pts) {
    var cx = 0, cy = 0;
    pts.forEach(function (p) { cx += p.x / 4; cy += p.y / 4; });
    var sorted = pts.slice().sort(function (a, b) { return Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx); });
    // atan2 ascending is clockwise on screen (y down). Start at the corner closest to the top-left.
    var start = 0, best = Infinity;
    sorted.forEach(function (p, i) { var s = p.x + p.y; if (s < best) { best = s; start = i; } });
    var out = [];
    for (var k = 0; k < 4; k++) out.push(sorted[(start + k) % 4]);
    return out; // TL, TR, BR, BL (relative to the photo)
  }

  function polygonArea(pts) {
    var a = 0;
    for (var i = 0; i < pts.length; i++) { var j = (i + 1) % pts.length; a += pts[i].x * pts[j].y - pts[j].x * pts[i].y; }
    return Math.abs(a) / 2;
  }

  function isConvexQuad(pts) {
    var sign = 0;
    for (var i = 0; i < 4; i++) {
      var a = pts[i], b = pts[(i + 1) % 4], c = pts[(i + 2) % 4];
      var cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cross) < 1e-6) return false;
      var s = cross > 0 ? 1 : -1;
      if (!sign) sign = s; else if (s !== sign) return false;
    }
    return true;
  }

  function quadsFromMask(cv, mask, area) {
    var contours = new cv.MatVector(), hierarchy = new cv.Mat();
    var found = [];
    try {
      cv.findContours(mask, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      var list = [];
      for (var i = 0; i < contours.size(); i++) {
        var c = contours.get(i);
        list.push({ c: c, a: cv.contourArea(c) });
      }
      list.sort(function (p, q) { return q.a - p.a; });
      list.forEach(function (item, idx) {
        var c = item.c;
        if (idx < 6 && item.a >= 0.12 * area && item.a <= 0.98 * area) {
          var hull = new cv.Mat();
          try {
            cv.convexHull(c, hull, false, true);
            var peri = cv.arcLength(hull, true);
            var eps = [0.02, 0.03, 0.04, 0.05, 0.06, 0.08];
            for (var e = 0; e < eps.length; e++) {
              var ap = new cv.Mat();
              cv.approxPolyDP(hull, ap, eps[e] * peri, true);
              if (ap.rows === 4 && cv.isContourConvex(ap)) {
                var pts = [];
                for (var k = 0; k < 4; k++) pts.push({ x: ap.data32S[k * 2], y: ap.data32S[k * 2 + 1] });
                var q = orderCorners(pts);
                var qa = polygonArea(q);
                if (qa >= 0.85 * item.a && isConvexQuad(q)) found.push({ area: qa, q: q });
                ap.delete();
                break;
              }
              ap.delete();
            }
          } finally { hull.delete(); }
        }
        c.delete();
      });
    } finally { contours.delete(); hierarchy.delete(); }
    found.sort(function (a, b) { return b.area - a.area; });
    return found;
  }

  // Refine a quad by fitting a line to the contour points along each side (middle 70%)
  // and intersecting adjacent lines. Rounded corners from morphology are corrected.
  function fitLineJS(cv, pts) {
    var flat = [];
    pts.forEach(function (p) { flat.push(p.x, p.y); });
    var m = cv.matFromArray(pts.length, 1, cv.CV_32FC2, flat);
    var line = new cv.Mat();
    try {
      cv.fitLine(m, line, cv.DIST_HUBER, 0, 0.01, 0.01);
      var d = line.data32F;
      return { px: d[2], py: d[3], dx: d[0], dy: d[1] };
    } finally { m.delete(); line.delete(); }
  }
  function intersectLines(l1, l2) {
    var det = l1.dx * (-l2.dy) - (-l2.dx) * l1.dy;
    if (Math.abs(det) < 1e-9) return null;
    var bx = l2.px - l1.px, by = l2.py - l1.py;
    var t = (bx * (-l2.dy) - (-l2.dx) * by) / det;
    return { x: l1.px + t * l1.dx, y: l1.py + t * l1.dy };
  }
  function refineQuad(cv, mask, q) {
    var contours = new cv.MatVector(), hierarchy = new cv.Mat();
    var best = null, bestArea = 0;
    try {
      cv.findContours(mask, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE);
      for (var i = 0; i < contours.size(); i++) {
        var c = contours.get(i);
        var a = cv.contourArea(c);
        if (a >= 0.1 * mask.rows * mask.cols && a > bestArea) {
          if (best) best.delete();
          best = c; bestArea = a;
        } else c.delete();
      }
      if (!best) return null;
      var data = best.data32S;
      var pts = [];
      for (var k = 0; k < data.length; k += 2) pts.push({ x: data[k], y: data[k + 1] });
      var lines = [];
      for (var s = 0; s < 4; s++) {
        var a0 = q[s], b0 = q[(s + 1) % 4];
        var ux = b0.x - a0.x, uy = b0.y - a0.y;
        var L = Math.hypot(ux, uy);
        if (L < 5) return null;
        ux /= L; uy /= L;
        var maxD = Math.max(6, 0.03 * L);
        var sel = pts.filter(function (p) {
          var rx = p.x - a0.x, ry = p.y - a0.y;
          var t = (rx * ux + ry * uy) / L;
          var dd = Math.abs(-rx * uy + ry * ux);
          return t > 0.15 && t < 0.85 && dd < maxD;
        });
        if (sel.length < 10) return null;
        lines.push(fitLineJS(cv, sel));
      }
      var out = [];
      for (var j = 0; j < 4; j++) {
        var ip = intersectLines(lines[(j + 3) % 4], lines[j]);
        if (!ip || !isFinite(ip.x) || !isFinite(ip.y)) return null;
        if (Math.hypot(ip.x - q[j].x, ip.y - q[j].y) > 0.08 * Math.max(mask.rows, mask.cols)) return null;
        out.push(ip);
      }
      return isConvexQuad(out) ? orderCorners(out) : null;
    } catch (e) {
      return null;
    } finally {
      if (best) best.delete();
      contours.delete(); hierarchy.delete();
    }
  }

  // Returns { corners: [TL, TR, BR, BL] in source-canvas pixels, detected: boolean }.
  async function detect(src) {
    var fallback = { corners: insetRect(src.width, src.height), detected: false };
    var cv;
    try { cv = (await loadOpenCv()).cv; } catch (e) { return fallback; }
    var scale = Math.min(1, DETECT_LONG / Math.max(src.width, src.height));
    var small = makeCanvas(Math.max(1, Math.round(src.width * scale)), Math.max(1, Math.round(src.height * scale)));
    small.getContext('2d').drawImage(src, 0, 0, small.width, small.height);
    var mats = [];
    function keep(m) { mats.push(m); return m; }
    try {
      var rgba = keep(cv.imread(small));
      var gray = keep(new cv.Mat());
      cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
      var area = small.width * small.height;
      var k = keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7, 7)));
      // 1) The paper is brighter than the background.
      var th = keep(new cv.Mat());
      cv.threshold(gray, th, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
      cv.morphologyEx(th, th, cv.MORPH_CLOSE, k);
      cv.morphologyEx(th, th, cv.MORPH_OPEN, k);
      var found = quadsFromMask(cv, th, area);
      var mask = th;
      if (!found.length) {
        // 2) Edges.
        var edges = keep(new cv.Mat());
        cv.Canny(gray, edges, 50, 150);
        var k5 = keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));
        cv.dilate(edges, edges, k5);
        found = quadsFromMask(cv, edges, area);
        mask = edges;
      }
      if (!found.length) return fallback;
      var q = refineQuad(cv, mask, found[0].q) || found[0].q;
      var fx = src.width / small.width, fy = src.height / small.height;
      return { corners: q.map(function (p) { return { x: p.x * fx, y: p.y * fy }; }), detected: true };
    } catch (e) {
      return fallback;
    } finally {
      mats.forEach(function (m) { try { m.delete(); } catch (e) {} });
      release(small);
    }
  }

  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  function outputSize(corners, rotation) {
    var q = corners;
    var w = (dist(q[1], q[0]) + dist(q[2], q[3])) / 2;
    var h = (dist(q[3], q[0]) + dist(q[2], q[1])) / 2;
    var portrait = h >= w;
    if (rotation % 2) portrait = !portrait;
    return portrait ? { w: Math.round(OUT_LONG * A4), h: OUT_LONG } : { w: OUT_LONG, h: Math.round(OUT_LONG * A4) };
  }

  function warp(cv, src, corners, rotation) {
    var size = outputSize(corners, rotation);
    // Before rotation the page keeps its own orientation.
    var W = (rotation % 2) ? size.h : size.w, H = (rotation % 2) ? size.w : size.h;
    var mats = [];
    var out = makeCanvas(W, H);
    try {
      var img = cv.imread(src); mats.push(img);
      var srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [corners[0].x, corners[0].y, corners[1].x, corners[1].y,
        corners[3].x, corners[3].y, corners[2].x, corners[2].y]); mats.push(srcTri);
      var dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, W - 1, 0, 0, H - 1, W - 1, H - 1]); mats.push(dstTri);
      var M = cv.getPerspectiveTransform(srcTri, dstTri); mats.push(M);
      var dst = new cv.Mat(); mats.push(dst);
      cv.warpPerspective(img, dst, M, new cv.Size(W, H), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(255, 255, 255, 255));
      cv.imshow(out, dst);
    } finally { mats.forEach(function (m) { try { m.delete(); } catch (e) {} }); }
    if (rotation % 4) {
      var r = rotation % 4;
      var rc = makeCanvas(r % 2 ? out.height : out.width, r % 2 ? out.width : out.height);
      var ctx = rc.getContext('2d');
      ctx.translate(rc.width / 2, rc.height / 2);
      ctx.rotate(r * Math.PI / 2);
      ctx.drawImage(out, -out.width / 2, -out.height / 2);
      release(out);
      out = rc;
    }
    return out;
  }

  function odd(n) { n = Math.round(n); return n % 2 ? n : n + 1; }

  // Illumination-normalized gray image (removes shadows), returned as a Mat the caller deletes.
  function normalizedGray(cv, rgba, mats) {
    var g = new cv.Mat(); mats.push(g);
    cv.cvtColor(rgba, g, cv.COLOR_RGBA2GRAY);
    var k = odd(Math.max(15, Math.max(g.rows, g.cols) / 40));
    var kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(k, k)); mats.push(kernel);
    var bg = new cv.Mat(); mats.push(bg);
    cv.morphologyEx(g, bg, cv.MORPH_CLOSE, kernel);
    cv.GaussianBlur(bg, bg, new cv.Size(0, 0), k / 3, k / 3, cv.BORDER_DEFAULT);
    var norm = new cv.Mat(); mats.push(norm);
    cv.divide(g, bg, norm, 255);
    return norm;
  }

  // filter: 'scan' (clean B/W), 'gray', 'color'
  function applyFilter(cv, canvas, filter) {
    if (filter === 'color') return canvas;
    var mats = [];
    try {
      var rgba = cv.imread(canvas); mats.push(rgba);
      var norm = normalizedGray(cv, rgba, mats);
      if (filter === 'gray') {
        cv.normalize(norm, norm, 0, 255, cv.NORM_MINMAX, cv.CV_8U);
        cv.imshow(canvas, norm);
      } else {
        var bs = odd(Math.max(15, Math.max(norm.rows, norm.cols) / 24));
        var bw = new cv.Mat(); mats.push(bw);
        cv.adaptiveThreshold(norm, bw, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, bs, 12);
        cv.imshow(canvas, bw);
      }
    } finally { mats.forEach(function (m) { try { m.delete(); } catch (e) {} }); }
    return canvas;
  }

  function canvasBlob(canvas, type, q) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (b) { b ? resolve(b) : reject(new Error('לא ניתן לעבד את התמונה.')); }, type, q);
    });
  }

  // Full processing: returns { blob, width, height, canvas } ; caller releases canvas.
  async function render(src, corners, rotation, filter) {
    var cv = (await loadOpenCv()).cv;
    var warped = warp(cv, src, corners, rotation % 4);
    applyFilter(cv, warped, filter);
    var blob = await canvasBlob(warped, 'image/jpeg', JPEG_QUALITY);
    return { blob: blob, width: warped.width, height: warped.height, canvas: warped };
  }

  // ------------------------------------------------------------ editor UI
  function el(tag, text, cls) {
    var e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function button(text, fn, cls) {
    var b = el('button', text, cls || 'btn');
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }

  /* editPage({ blob, label, mobile, retake, onDone(page), onRetake(), onCancel() })
     page = { blob, url, width, height, filter }
     Resolves when the editor is closed. */
  function editPage(opts) {
    return new Promise(function (resolve) {
      var overlay = el('div', null, 'scan-overlay noprint');
      overlay.id = 'scan-editor';
      overlay.setAttribute('dir', 'rtl');
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      var head = el('div', null, 'scan-head');
      head.appendChild(el('h2', opts.label || 'סריקת עמוד'));
      var cancelTop = button('ביטול', function () { finish('cancel'); }, 'btn small');
      head.appendChild(cancelTop);
      overlay.appendChild(head);
      var hint = el('div', 'מזהה את קצוות הדף…', 'scan-hint');
      overlay.appendChild(hint);
      var stage = el('div', null, 'scan-stage');
      var view = makeCanvas(1, 1);
      view.className = 'scan-canvas';
      stage.appendChild(view);
      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'scan-quad');
      var poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      svg.appendChild(poly);
      stage.appendChild(svg);
      var handles = [];
      for (var i = 0; i < 4; i++) {
        var hd = el('div', null, 'scan-handle');
        hd.dataset.corner = String(i);
        hd.setAttribute('role', 'slider');
        hd.setAttribute('aria-label', ['פינה שמאלית עליונה', 'פינה ימנית עליונה', 'פינה ימנית תחתונה', 'פינה שמאלית תחתונה'][i]);
        stage.appendChild(hd);
        handles.push(hd);
      }
      var loupe = makeCanvas(120, 120);
      loupe.className = 'scan-loupe';
      loupe.hidden = true;
      stage.appendChild(loupe);
      var preview = el('img', null, 'scan-preview');
      preview.alt = 'תצוגה מקדימה של העמוד הסרוק';
      preview.hidden = true;
      stage.appendChild(preview);
      overlay.appendChild(stage);

      var tools = el('div', null, 'scan-tools');
      var filters = el('div', null, 'scan-filters');
      filters.setAttribute('role', 'group');
      filters.setAttribute('aria-label', 'סינון');
      var filterButtons = {};
      [['scan', 'סריקה'], ['gray', 'גווני אפור'], ['color', 'צבע מקורי']].forEach(function (f) {
        var b = button(f[1], function () { state.filter = f[0]; updateFilterButtons(); showPreview(true); }, 'btn small scan-filter');
        b.dataset.filter = f[0];
        filterButtons[f[0]] = b;
        filters.appendChild(b);
      });
      tools.appendChild(filters);
      var rotate = button('סיבוב 90°', function () { state.rotation = (state.rotation + 1) % 4; showPreview(true); }, 'btn small scan-rotate');
      tools.appendChild(rotate);
      var toggle = button('תצוגה מקדימה', function () {
        if (state.mode === 'corners') showPreview(true); else showCorners();
      }, 'btn small scan-toggle');
      tools.appendChild(toggle);
      overlay.appendChild(tools);

      var actions = el('div', null, 'scan-actions');
      var retake = button(opts.mobile ? 'צילום מחדש' : 'בחירת עמוד אחר', function () { finish('retake'); }, 'btn scan-retake');
      var confirm = button('אישור עמוד', function () { accept(); }, 'btn primary scan-confirm');
      actions.appendChild(confirm);
      actions.appendChild(retake);
      overlay.appendChild(actions);
      var status = el('div', null, 'scan-status');
      status.setAttribute('role', 'status');
      overlay.appendChild(status);
      document.body.appendChild(overlay);

      var state = { src: null, corners: null, detected: false, filter: 'scan', rotation: 0, mode: 'corners',
                    closed: false, busy: false, previewUrl: null, drag: -1, viewScale: 1, ox: 0, oy: 0 };

      function updateFilterButtons() {
        Object.keys(filterButtons).forEach(function (k) {
          filterButtons[k].classList.toggle('active', k === state.filter);
          filterButtons[k].setAttribute('aria-pressed', k === state.filter ? 'true' : 'false');
        });
      }
      updateFilterButtons();

      function layout() {
        if (state.closed || !state.src) return;
        var rect = stage.getBoundingClientRect();
        var sw = state.src.width, sh = state.src.height;
        var pad = 26; // room for handles at the edges
        var scale = Math.min((rect.width - 2 * pad) / sw, (rect.height - 2 * pad) / sh);
        if (!(scale > 0)) scale = 0.1;
        var dw = Math.round(sw * scale), dh = Math.round(sh * scale);
        view.width = dw; view.height = dh;
        view.getContext('2d').drawImage(state.src, 0, 0, dw, dh);
        state.viewScale = scale;
        state.ox = Math.round((rect.width - dw) / 2);
        state.oy = Math.round((rect.height - dh) / 2);
        view.style.left = state.ox + 'px';
        view.style.top = state.oy + 'px';
        svg.style.left = '0px'; svg.style.top = '0px';
        svg.setAttribute('width', rect.width); svg.setAttribute('height', rect.height);
        preview.style.left = '0px'; preview.style.top = '0px';
        drawQuad();
      }
      function toScreen(p) { return { x: state.ox + p.x * state.viewScale, y: state.oy + p.y * state.viewScale }; }
      function drawQuad() {
        if (!state.corners) return;
        var pts = state.corners.map(toScreen);
        poly.setAttribute('points', pts.map(function (p) { return p.x + ',' + p.y; }).join(' '));
        pts.forEach(function (p, i) {
          handles[i].style.left = p.x + 'px';
          handles[i].style.top = p.y + 'px';
        });
      }
      function setCornersVisible(v) {
        svg.style.display = v ? '' : 'none';
        handles.forEach(function (h) { h.style.display = v ? '' : 'none'; });
        view.style.display = v ? '' : 'none';
      }
      function showCorners() {
        state.mode = 'corners';
        preview.hidden = true;
        setCornersVisible(true);
        toggle.textContent = 'תצוגה מקדימה';
        hint.textContent = state.detected ? 'גררו את הפינות אם צריך, ואשרו את העמוד.' : 'לא זוהו קצוות הדף. גררו את הפינות לקצוות הדף ואשרו.';
        layout();
      }

      var previewSeq = 0;
      async function showPreview(force) {
        if (state.closed || !state.src || !state.corners) return;
        var seq = ++previewSeq;
        state.mode = 'preview';
        toggle.textContent = 'תיקון פינות';
        hint.textContent = 'תצוגה מקדימה של העמוד הסרוק.';
        status.textContent = 'מעבד…';
        try {
          var res = await render(state.src, state.corners, state.rotation, state.filter);
          if (state.closed || seq !== previewSeq) { release(res.canvas); return; }
          if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
          state.previewUrl = URL.createObjectURL(res.blob);
          preview.src = state.previewUrl;
          release(res.canvas);
          setCornersVisible(false);
          preview.hidden = false;
          status.textContent = '';
        } catch (e) {
          status.textContent = (e && e.message) || 'העיבוד נכשל.';
        }
      }

      // ---- dragging corners
      function stagePoint(ev) {
        var r = stage.getBoundingClientRect();
        return { x: ev.clientX - r.left, y: ev.clientY - r.top };
      }
      function drawLoupe(idx, screen) {
        var size = 120, zoom = 2.5;
        loupe.width = size; loupe.height = size;
        var ctx = loupe.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size);
        var p = state.corners[idx];
        var srcSize = size / (state.viewScale * zoom);
        ctx.drawImage(state.src, p.x - srcSize / 2, p.y - srcSize / 2, srcSize, srcSize, 0, 0, size, size);
        // quad lines near the corner
        ctx.strokeStyle = '#D9A441'; ctx.lineWidth = 2;
        ctx.beginPath();
        [state.corners[(idx + 3) % 4], state.corners[idx], state.corners[(idx + 1) % 4]].forEach(function (q, k) {
          var x = size / 2 + (q.x - p.x) * state.viewScale * zoom, y = size / 2 + (q.y - p.y) * state.viewScale * zoom;
          if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.strokeStyle = '#0B5A4A'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(size / 2 - 12, size / 2); ctx.lineTo(size / 2 + 12, size / 2);
        ctx.moveTo(size / 2, size / 2 - 12); ctx.lineTo(size / 2, size / 2 + 12); ctx.stroke();
        var r = stage.getBoundingClientRect();
        var lx = screen.x - size / 2, ly = screen.y - size - 50;
        if (ly < 0) ly = screen.y + 50;
        lx = Math.max(0, Math.min(r.width - size, lx));
        loupe.style.left = lx + 'px';
        loupe.style.top = ly + 'px';
        loupe.hidden = false;
      }
      handles.forEach(function (hd, idx) {
        hd.addEventListener('pointerdown', function (ev) {
          if (state.mode !== 'corners' || state.busy || !state.corners) return;
          ev.preventDefault();
          state.drag = idx;
          var sp = stagePoint(ev);
          var hp = toScreen(state.corners[idx]);
          state.grabDX = hp.x - sp.x; state.grabDY = hp.y - sp.y;
          try { hd.setPointerCapture(ev.pointerId); } catch (e) {}
          hd.classList.add('active');
          drawLoupe(idx, hp);
        });
        hd.addEventListener('pointermove', function (ev) {
          if (state.drag !== idx) return;
          ev.preventDefault();
          var sp = stagePoint(ev);
          var x = (sp.x + state.grabDX - state.ox) / state.viewScale;
          var y = (sp.y + state.grabDY - state.oy) / state.viewScale;
          x = Math.max(0, Math.min(state.src.width, x));
          y = Math.max(0, Math.min(state.src.height, y));
          var next = state.corners.map(function (c) { return { x: c.x, y: c.y }; });
          next[idx] = { x: x, y: y };
          if (!isConvexQuad(next)) return;
          state.corners = next;
          drawQuad();
          drawLoupe(idx, toScreen(next[idx]));
        });
        function end(ev) {
          if (state.drag !== idx) return;
          state.drag = -1;
          hd.classList.remove('active');
          loupe.hidden = true;
          try { hd.releasePointerCapture(ev.pointerId); } catch (e) {}
        }
        hd.addEventListener('pointerup', end);
        hd.addEventListener('pointercancel', end);
      });

      function setBusy(b) {
        state.busy = b;
        overlay.querySelectorAll('button').forEach(function (x) { x.disabled = b; });
      }

      async function accept() {
        if (state.busy || !state.src || !state.corners) return;
        setBusy(true);
        status.textContent = 'מעבד את העמוד…';
        try {
          var res = await render(state.src, state.corners, state.rotation, state.filter);
          var page = { blob: res.blob, url: URL.createObjectURL(res.blob), width: res.width, height: res.height,
                       filter: state.filter, detected: state.detected };
          release(res.canvas);
          close();
          opts.onDone(page);
          resolve('done');
        } catch (e) {
          status.textContent = (e && e.message) || 'העיבוד נכשל.';
          setBusy(false);
        }
      }

      function close() {
        if (state.closed) return;
        state.closed = true;
        window.removeEventListener('resize', layout);
        if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
        release(state.src);
        release(view);
        release(loupe);
        state.src = null;
        overlay.remove();
      }
      function finish(kind) {
        if (state.busy) return;
        close();
        if (kind === 'retake' && opts.onRetake) opts.onRetake();
        else if (opts.onCancel) opts.onCancel();
        resolve(kind);
      }

      window.addEventListener('resize', layout);

      (async function () {
        setBusy(true);
        try {
          state.src = await decode(opts.blob);
          if (state.closed) return;
          layout();
          try { await loadOpenCv(); } catch (e) {}
          if (state.closed) return;
          var d = await detect(state.src);
          if (state.closed) return;
          state.corners = d.corners;
          state.detected = d.detected;
          setBusy(false);
          showCorners();
        } catch (e) {
          setBusy(false);
          status.textContent = (e && e.message) || 'לא ניתן לקרוא את התמונה.';
        }
      })();

      // Exposed for tests.
      overlay.__scanState = state;
    });
  }

  window.OFEK_SCAN = {
    loadOpenCv: loadOpenCv,
    decode: decode,
    detect: detect,
    render: render,
    release: release,
    insetRect: insetRect,
    orderCorners: orderCorners,
    isConvexQuad: isConvexQuad,
    outputSize: outputSize,
    OPENCV_SRC: OPENCV_SRC,
    editPage: editPage
  };
})();
