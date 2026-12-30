/* Document scanner for "סריקת טופס חתום" (קרדקס תרופות - אופק).
 * Loaded lazily, only when the scan screen opens.
 * Corner detection and perspective warp use OpenCV.js 4.13.0 (vendor/opencv.js, self-hosted, loaded lazily).
 * Nothing is stored in the browser: all images live in memory / blob URLs and are released when the dialog closes.
 */
(function () {
  'use strict';

  var OPENCV_SRC = './vendor/opencv.js?v=4.13.0';
  var WORK_LONG = 6000;     // retain normal camera photos at full resolution
  var WORK_PIXELS = 16000000; // below the iOS canvas limit
  var DETECT_LONG = 800;    // detection runs on a small copy
  var OUT_LONG = 3000;      // scanned page, long side (~256 DPI A4)
  var MIN_OUT_LONG = 2339;  // 200 DPI A4
  var JPEG_QUALITY = 0.85;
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
    var scale = Math.min(1, WORK_LONG / Math.max(w, h), Math.sqrt(WORK_PIXELS / (w * h)));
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

  // ------------------------------------------------------------ multi-strategy detection
  var AUTO_CONFIDENCE = 0.72;

  function clamp01(v) { return Math.max(0, Math.min(1, v)); }

  // Approximate a convex hull by a large inscribed quadrilateral.
  function largestInscribedQuad(points) {
    if (points.length < 4) return null;
    var p = points;
    if (p.length > 80) {
      p = [];
      for (var i = 0; i < 80; i++) p.push(points[Math.floor(i * points.length / 80)]);
    }
    function extreme(fn) {
      var bi = 0, bv = -Infinity;
      p.forEach(function (q, i) { var v = fn(q); if (v > bv) { bv = v; bi = i; } });
      return bi;
    }
    var idx = [extreme(function (q) { return -q.x - q.y; }), extreme(function (q) { return q.x - q.y; }),
               extreme(function (q) { return q.x + q.y; }), extreme(function (q) { return -q.x + q.y; })];
    var area = polygonArea(idx.map(function (i) { return p[i]; }));
    for (var it = 0; it < 3; it++) {
      var changed = false;
      for (var k = 0; k < 4; k++) {
        for (var j = 0; j < p.length; j++) {
          var q = idx.map(function (v, z) { return p[z === k ? j : v]; });
          q = orderCorners(q);
          var a = polygonArea(q);
          if (a > area + 0.01) { area = a; idx[k] = j; changed = true; }
        }
      }
      if (!changed) break;
    }
    return orderCorners(idx.map(function (i) { return { x: p[i].x, y: p[i].y }; }));
  }

  // Returns { corners: [TL, TR, BR, BL] in source-canvas pixels, detected, confidence }.
  async function detect(src) {
    var fallback = { corners: insetRect(src.width, src.height), detected: false, confidence: 0 };
    var cv;
    try { cv = (await loadOpenCv()).cv; } catch (e) { return fallback; }
    var scale = Math.min(1, DETECT_LONG / Math.max(src.width, src.height));
    var W = Math.max(1, Math.round(src.width * scale)), H = Math.max(1, Math.round(src.height * scale));
    var small = makeCanvas(W, H);
    small.getContext('2d').drawImage(src, 0, 0, W, H);
    var mats = [];
    function keep(m) { mats.push(m); return m; }
    function mat() { return keep(new cv.Mat()); }
    try {
      var rgba = keep(cv.imread(small));
      var rgb = mat();
      cv.GaussianBlur(rgba, rgba, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
      cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
      var pix = rgba.data.slice();
      var gray = mat(), lab = mat(), light = mat(), neutral = mat(), value = mat();
      cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
      cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
      light.create(H, W, cv.CV_8UC1);
      neutral.create(H, W, cv.CV_8UC1);
      value.create(H, W, cv.CV_8UC1);
      var ld = light.data, nd = neutral.data, vd = value.data, labd = lab.data;

      // Neutral, bright pixels are characteristic of white paper; wood is warm and saturated.
      var nf = new Uint8Array(W * H);
      for (var i = 0; i < W * H; i++) {
        var r = pix[i * 4], g = pix[i * 4 + 1], b = pix[i * 4 + 2];
        nf[i] = Math.round(0.55 * gray.data[i] + 0.45 * Math.min(r, g, b));
        ld[i] = labd[i * 3];
        nd[i] = nf[i];
        vd[i] = Math.max(r, g, b);
      }

      var area = W * H;
      var candidates = [], lines = [];
      var unit = Math.max(W, H) / 800;

      function addQuad(q, method) {
        if (!q || q.length !== 4) return;
        q = orderCorners(q);
        if (!isConvexQuad(q)) return;
        for (var i = 0; i < 4; i++) {
          if (q[i].x < -4 || q[i].y < -4 || q[i].x > W + 3 || q[i].y > H + 3) return;
        }
        if (polygonArea(q) < area * 0.08) return;
        for (var j = 0; j < candidates.length; j++) {
          var same = true;
          for (var k = 0; k < 4; k++) {
            if (Math.hypot(candidates[j].q[k].x - q[k].x, candidates[j].q[k].y - q[k].y) > 3) { same = false; break; }
          }
          if (same) return;
        }
        candidates.push({ q: q, method: method });
      }

      function pointsOf(c) {
        var a = c.data32S, out = [];
        for (var i = 0; i < a.length; i += 2) out.push({ x: a[i], y: a[i + 1] });
        return out;
      }

      function collect(mask, method, all) {
        var contours = new cv.MatVector(), hierarchy = new cv.Mat(), list = [];
        try {
          cv.findContours(mask, contours, hierarchy, all ? cv.RETR_LIST : cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
          for (var i = 0; i < contours.size(); i++) {
            var c = contours.get(i), a = cv.contourArea(c);
            if (a >= area * 0.08) list.push({ c: c, a: a }); else c.delete();
          }
          list.sort(function (p, q) { return q.a - p.a; });
          list.slice(0, 6).forEach(function (item) {
            var c = item.c, hull = new cv.Mat();
            try {
              cv.convexHull(c, hull, false, true);
              var peri = cv.arcLength(hull, true), hullArea = cv.contourArea(hull);
              var eps = [0.01, 0.015, 0.02, 0.03, 0.04, 0.055, 0.075];
              var found4 = false;
              for (var e = 0; e < eps.length; e++) {
                var ap = new cv.Mat();
                try {
                  cv.approxPolyDP(hull, ap, eps[e] * peri, true);
                  if (ap.rows === 4 && cv.isContourConvex(ap)) {
                    addQuad(pointsOf(ap), method);
                    found4 = true;
                    break;
                  }
                } finally { ap.delete(); }
              }
              if (!found4 || item.a < 0.94 * hullArea) {
                var reduced = new cv.Mat();
                try {
                  cv.approxPolyDP(hull, reduced, 0.006 * peri, true);
                  var big = largestInscribedQuad(pointsOf(reduced));
                  if (big && polygonArea(big) > 0.65 * item.a) addQuad(big, method);
                } finally { reduced.delete(); }
              }
              if (!found4 && item.a > 0.75 * hullArea) {
                var rr = cv.minAreaRect(hull), ang = rr.angle * Math.PI / 180;
                var cs = Math.cos(ang), sn = Math.sin(ang), hw = rr.size.width / 2, hh = rr.size.height / 2;
                var box = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(function (v) {
                  return {
                    x: Math.max(0, Math.min(W - 1, rr.center.x + v[0] * cs - v[1] * sn)),
                    y: Math.max(0, Math.min(H - 1, rr.center.y + v[0] * sn + v[1] * cs))
                  };
                });
                addQuad(box, method + '-rect');
              }
            } finally { hull.delete(); }
          });
        } finally {
          list.forEach(function (item) { item.c.delete(); });
          contours.delete(); hierarchy.delete();
        }
      }

      var k3 = keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3)));
      var k5 = keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5)));
      var k7 = keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(7, 7)));

      function segmented(channel, method, otsuExtra) {
        var m = new cv.Mat();
        try {
          var thr = cv.threshold(channel, m, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
          var th = typeof thr === 'number' ? thr : thr.threshold;
          var thresholds = [null];
          if (otsuExtra) {
            // Additional thresholds separate paper from bright reflections on the table.
            otsuExtra.forEach(function (f) { thresholds.push(th + (255 - th) * f); });
          }
          thresholds.forEach(function (t) {
            if (t !== null) {
              var cur = t;
              // Keep adaptive thresholds meaningful: never exceed a high percentile of the image.
              if (cur > highNeutral) cur = (th + highNeutral) / 2;
              cv.threshold(channel, m, cur, 255, cv.THRESH_BINARY);
            } else cv.threshold(channel, m, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
            cv.morphologyEx(m, m, cv.MORPH_CLOSE, k5);
            cv.morphologyEx(m, m, cv.MORPH_OPEN, k3);
            collect(m, method, false);
          });
        } finally { m.delete(); }
      }

      var hist = new Uint32Array(256);
      for (i = 0; i < nf.length; i++) hist[nf[i]]++;
      var cum = 0, highNeutral = 255;
      for (i = 0; i < 256; i++) { cum += hist[i]; if (cum >= area * 0.92) { highNeutral = i; break; } }

      segmented(light, 'light', null);
      segmented(neutral, 'neutral', [-0.35, 0.18, 0.35, 0.52]);
      segmented(value, 'value', null);

      // Color-relative segmentation: normalize brightness locally to tolerate shadows.
      var local = mat();
      var ck = keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(31, 31)));
      cv.dilate(neutral, local, ck);
      cv.GaussianBlur(local, local, new cv.Size(31, 31), 0, 0, cv.BORDER_DEFAULT);
      var relative = mat();
      cv.divide(neutral, local, relative, 255);
      segmented(relative, 'relative', null);

      var adaptive = new cv.Mat();
      try {
        cv.adaptiveThreshold(neutral, adaptive, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 101, -3);
        // Suppress dark background that adaptive thresholding can mark as foreground.
        var ad = adaptive.data;
        var cutoff = highNeutral * 0.45;
        for (i = 0; i < area; i++) if (nf[i] < cutoff) ad[i] = 0;
        cv.morphologyEx(adaptive, adaptive, cv.MORPH_CLOSE, k5);
        cv.morphologyEx(adaptive, adaptive, cv.MORPH_OPEN, k3);
        collect(adaptive, 'adaptive', false);
      } finally { adaptive.delete(); }

      var edgeUnion = mat();
      [[20, 60, gray], [40, 120, neutral], [70, 180, light]].forEach(function (t, ti) {
        var e = new cv.Mat(), closed = new cv.Mat();
        try {
          cv.Canny(t[2], e, t[0], t[1]);
          if (ti === 0) e.copyTo(edgeUnion); else cv.bitwise_or(edgeUnion, e, edgeUnion);
          cv.dilate(e, closed, ti === 0 ? k3 : k5);
          collect(closed, 'canny', true);
        } finally { e.delete(); closed.delete(); }
      });

      // Long straight edges can still define the page when segmentation merges it with the background.
      function addLine(l) {
        for (var j = 0; j < lines.length; j++) {
          var o = lines[j];
          var cross = Math.abs(o.dx * l.dy - o.dy * l.dx);
          var d1 = Math.abs((l.px - o.px) * o.dy - (l.py - o.py) * o.dx);
          if (cross < 0.07 && d1 < 7 * Math.max(0.6, unit)) {
            o.weight += l.weight;
            return;
          }
        }
        lines.push(l);
      }
      var hough = new cv.Mat();
      try {
        cv.HoughLinesP(edgeUnion, hough, 1, Math.PI / 360, 45, Math.min(W, H) * 0.18, 12);
        var segs = [];
        for (i = 0; i < hough.rows; i++) {
          var d = hough.data32S, o = i * 4;
          var dx = d[o + 2] - d[o], dy = d[o + 3] - d[o + 1], len = Math.hypot(dx, dy);
          if (len > 0) segs.push({ px: (d[o] + d[o + 2]) / 2, py: (d[o + 1] + d[o + 3]) / 2, dx: dx / len, dy: dy / len, weight: len });
        }
        segs.sort(function (a, b) { return b.weight - a.weight; });
        segs.forEach(addLine);
      } finally { hough.delete(); }
      lines.sort(function (a, b) { return b.weight - a.weight; });

      function lineOf(a, b) {
        var dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
        return { px: a.x, py: a.y, dx: dx / len, dy: dy / len };
      }
      function quadFromLines(ls) {
        var q = [];
        for (var j = 0; j < 4; j++) {
          var p = intersectLines(ls[(j + 3) % 4], ls[j]);
          if (!p || !isFinite(p.x) || !isFinite(p.y)) return null;
          q.push(p);
        }
        // Reject hourglass intersections: preserve the cyclic order.
        if (!isConvexQuad(q)) return null;
        var ordered = orderCorners(q);
        return ordered;
      }

      var hl = lines.slice(0, 18);
      // Build quadrilaterals from pairs of approximately opposite lines.
      var pairs = [];
      for (var a1 = 0; a1 < hl.length; a1++) {
        for (var a2 = a1 + 1; a2 < hl.length; a2++) {
          var l1 = hl[a1], l2 = hl[a2];
          var cr = Math.abs(l1.dx * l2.dy - l1.dy * l2.dx);
          var sep = Math.abs((l2.px - l1.px) * l1.dy - (l2.py - l1.py) * l1.dx);
          if (cr < 0.5 && sep > Math.min(W, H) * 0.2) pairs.push([a1, a2]);
        }
      }
      var combos = 0;
      for (var p1 = 0; p1 < pairs.length && combos < 600; p1++) {
        for (var p2 = p1 + 1; p2 < pairs.length && combos < 600; p2++) {
          var A = pairs[p1], B = pairs[p2];
          if (A[0] === B[0] || A[0] === B[1] || A[1] === B[0] || A[1] === B[1]) continue;
          var u = hl[A[0]], v = hl[B[0]];
          if (Math.abs(u.dx * v.dy - u.dy * v.dx) < 0.65) continue;
          combos++;
          var qq = [intersectLines(hl[A[0]], hl[B[0]]), intersectLines(hl[A[0]], hl[B[1]]),
                    intersectLines(hl[A[1]], hl[B[1]]), intersectLines(hl[A[1]], hl[B[0]])];
          if (qq.every(function (p) { return p && isFinite(p.x) && isFinite(p.y); })) addQuad(qq, 'hough');
        }
      }

      function idx(x, y) {
        x = Math.max(0, Math.min(W - 1, Math.round(x)));
        y = Math.max(0, Math.min(H - 1, Math.round(y)));
        return y * W + x;
      }
      function inside(x, y) { return x >= 0 && y >= 0 && x <= W - 1 && y <= H - 1; }
      function transition(x, y, nx, ny, off) {
        var ix = x - nx * off, iy = y - ny * off, ox = x + nx * off, oy = y + ny * off;
        var a = idx(ix, iy), b = idx(ox, oy);
        var signed = nf[a] - nf[b];
        a *= 4; b *= 4;
        var color = Math.abs(pix[a] - pix[b]) + Math.abs(pix[a + 1] - pix[b + 1]) + Math.abs(pix[a + 2] - pix[b + 2]);
        return { signed: signed, color: color / 3 };
      }

      // Clockwise quad: outward normal of (ux, uy) is (uy, -ux).
      function scoreQuad(q) {
        q = orderCorners(q);
        if (!isConvexQuad(q)) return null;
        var qa = polygonArea(q), frac = qa / area;
        if (frac < 0.08 || frac > 0.995) return null;
        var angleScore = 1, sides = [], contrastSum = 0, badBorder = 0, borderSides = 0;
        for (var j = 0; j < 4; j++) {
          var p = q[j], prev = q[(j + 3) % 4], n = q[(j + 1) % 4];
          if (p.x < -3 || p.y < -3 || p.x > W + 2 || p.y > H + 2) return null;
          var ax = prev.x - p.x, ay = prev.y - p.y, bx = n.x - p.x, by = n.y - p.y;
          var cos = (ax * bx + ay * by) / ((Math.hypot(ax, ay) * Math.hypot(bx, by)) || 1);
          var angle = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
          if (angle < 45 || angle > 135) return null;
          angleScore *= 1 - Math.min(0.8, Math.pow(Math.abs(angle - 90) / 65, 2));
        }
        for (var s = 0; s < 4; s++) {
          var p0 = q[s], p1s = q[(s + 1) % 4];
          var dx = p1s.x - p0.x, dy = p1s.y - p0.y, len = Math.hypot(dx, dy);
          if (len < Math.min(W, H) * 0.15) return null;
          var nx = dy / len, ny = -dx / len;
          var hits = 0, total = 0, csum = 0, borders = 0;
          var N = 30;
          for (var k = 0; k < N; k++) {
            var t = 0.06 + 0.88 * (k + 0.5) / N;
            var x = p0.x + dx * t, y = p0.y + dy * t;
            var isBorder = x <= 3 || y <= 3 || x >= W - 4 || y >= H - 4;
            if (isBorder && !inside(x + nx * 6, y + ny * 6)) {
              borders++;
              continue;
            }
            var best = 0, bestContrast = 0;
            // Search a narrow band to allow for small localization errors.
            for (var z = -1; z <= 1; z++) {
              var xx = x + nx * z * 2, yy = y + ny * z * 2;
              var tr = transition(xx, yy, nx, ny, 4);
              var tr2 = transition(xx, yy, nx, ny, 9);
              var positive = Math.max(tr.signed, tr2.signed * 0.9);
              var val = clamp01((positive - 6) / 45);
              // A paper edge can also be distinguished by color alone.
              if (tr.signed > -8 && tr2.signed > -12) val = Math.max(val, clamp01((tr.color - 12) / 65) * 0.9);
              if (z !== 0) val *= 0.94;
              if (val > best) { best = val; bestContrast = Math.max(tr.color, tr2.color); }
            }
            hits += best;
            csum += bestContrast;
            total++;
          }
          if (borders > N * 0.5) {
            borderSides++;
            // The image boundary is acceptable only if the paper continues right up to it.
            var paper = 0;
            for (k = 0; k < 12; k++) {
              var bt = 0.1 + 0.8 * k / 11;
              var bxx = p0.x + dx * bt - nx * 8, byy = p0.y + dy * bt - ny * 8;
              if (nf[idx(bxx, byy)] >= highNeutral * 0.65) paper++;
            }
            if (paper >= 11 && borders >= N * 0.85) sides.push(0.62);
            else { sides.push(0.1); badBorder++; }
          } else {
            sides.push(total ? hits / total : 0);
            contrastSum += total ? csum / total : 0;
          }
        }
        var mean = 0, min = 1;
        sides.forEach(function (v2) { mean += v2 / 4; min = Math.min(min, v2); });
        var w1 = Math.hypot(q[1].x - q[0].x, q[1].y - q[0].y);
        var w2 = Math.hypot(q[2].x - q[3].x, q[2].y - q[3].y);
        var h1 = Math.hypot(q[3].x - q[0].x, q[3].y - q[0].y);
        var h2 = Math.hypot(q[2].x - q[1].x, q[2].y - q[1].y);
        var ww = (w1 + w2) / 2, hh2 = (h1 + h2) / 2;
        var ratio = Math.min(ww, hh2) / Math.max(ww, hh2);
        var aspect = Math.exp(-Math.abs(Math.log(ratio / A4)) * 1.6);

        // Compare the interior with a surrounding ring in normalized page coordinates.
        var insideVals = [], outsideVals = [];
        function at(u2, v3) {
          var x = (1 - u2) * (1 - v3) * q[0].x + u2 * (1 - v3) * q[1].x + u2 * v3 * q[2].x + (1 - u2) * v3 * q[3].x;
          var y = (1 - u2) * (1 - v3) * q[0].y + u2 * (1 - v3) * q[1].y + u2 * v3 * q[2].y + (1 - u2) * v3 * q[3].y;
          return inside(x, y) ? nf[idx(x, y)] : null;
        }
        for (var gy = 0; gy < 7; gy++) for (var gx = 0; gx < 7; gx++) {
          var iv = at(0.08 + gx * 0.84 / 6, 0.08 + gy * 0.84 / 6);
          if (iv !== null) insideVals.push(iv);
        }
        for (k = 0; k < 8; k++) {
          var tt = 0.1 + k * 0.8 / 7;
          [[-0.06, tt], [1.06, tt], [tt, -0.06], [tt, 1.06]].forEach(function (c) {
            var ov = at(c[0], c[1]); if (ov !== null) outsideVals.push(ov);
          });
        }
        function median(a) {
          if (!a.length) return 0;
          a.sort(function (x1, x2) { return x1 - x2; });
          return a[Math.floor(a.length / 2)];
        }
        var mi = median(insideVals), mo = median(outsideVals);
        var contrast = outsideVals.length ? clamp01((mi - mo) / 65) : 0.3;
        // Interior consistency: most samples inside a page should be lighter than its surroundings.
        var consistent = insideVals.length ? insideVals.filter(function (v4) { return v4 >= mi - 65; }).length / insideVals.length : 0;
        var areaScore = 0.55 + 0.45 * Math.sqrt(Math.min(1, frac / 0.55));
        var edgeScore = 0.62 * mean + 0.38 * min;
        var quality = 0.57 * edgeScore + 0.20 * contrast + 0.10 * aspect + 0.08 * angleScore + 0.05 * consistent;
        var score = quality * areaScore;
        if (badBorder) score *= Math.pow(0.55, badBorder);
        if (borderSides > 1) score *= 0.85;
        var confidence = clamp01((score - 0.25) / 0.55);
        if (min < 0.42 || mean < 0.58 || contrast < 0.25 || badBorder) confidence = Math.min(confidence, 0.65);
        return { q: q, score: score, confidence: confidence, sides: sides, contrast: contrast, aspect: aspect };
      }

      // Locate the strongest image transition near each side, fit lines and intersect them.
      function refineByEdges(q) {
        var fitted = [];
        for (var s = 0; s < 4; s++) {
          var a = q[s], b = q[(s + 1) % 4];
          var dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
          if (len < 5) return null;
          var nx = dy / len, ny = -dx / len;
          var pts = [], radius = Math.max(4, Math.min(12, len * 0.025));
          for (var k = 0; k < 40; k++) {
            var t = 0.10 + 0.80 * k / 39;
            var x = a.x + dx * t, y = a.y + dy * t;
            var best = 0, bp = null;
            for (var z = -radius; z <= radius; z += 1) {
              var xx = x + nx * z, yy = y + ny * z;
              if (!inside(xx - nx * 2, yy - ny * 2) || !inside(xx + nx * 2, yy + ny * 2)) continue;
              var tr = transition(xx, yy, nx, ny, 1.5);
              var v = Math.max(0, tr.signed) + 0.45 * tr.color;
              v *= 1 - 0.25 * Math.abs(z) / (radius + 1);
              if (v > best) { best = v; bp = { x: xx, y: yy }; }
            }
            if (bp && best > 12) pts.push(bp);
          }
          if (pts.length < 12) { fitted.push(lineOf(a, b)); continue; }
          var l = fitLineJS(cv, pts);
          var residual = pts.filter(function (p) {
            return Math.abs((p.x - l.px) * l.dy - (p.y - l.py) * l.dx) < 2.5;
          });
          if (residual.length >= 12) l = fitLineJS(cv, residual);
          fitted.push(l);
        }
        var out = [];
        for (var j = 0; j < 4; j++) {
          var ip = intersectLines(fitted[(j + 3) % 4], fitted[j]);
          if (!ip || !isFinite(ip.x) || !isFinite(ip.y)) return null;
          if (Math.hypot(ip.x - q[j].x, ip.y - q[j].y) > 0.045 * Math.max(W, H)) return null;
          out.push({ x: Math.max(0, Math.min(W - 1, ip.x)), y: Math.max(0, Math.min(H - 1, ip.y)) });
        }
        return isConvexQuad(out) ? orderCorners(out) : null;
      }

      var scored = [];
      candidates.forEach(function (c) {
        var sc = scoreQuad(c.q);
        if (sc) { sc.method = c.method; scored.push(sc); }
      });
      scored.sort(function (a, b) { return b.score - a.score; });

      // Recombine sides of the strongest candidates to repair a single misplaced edge.
      var top = scored.slice(0, 10), mixed = [];
      for (var ti = 0; ti < Math.min(4, top.length); ti++) {
        for (var tj = 0; tj < top.length; tj++) {
          if (ti === tj) continue;
          for (var s = 0; s < 4; s++) {
            if (top[ti].sides[s] > 0.85) continue;
            var ls = [];
            for (var ss = 0; ss < 4; ss++) {
              var base = ss === s ? top[tj].q : top[ti].q;
              ls.push(lineOf(base[ss], base[(ss + 1) % 4]));
            }
            var mq = [];
            for (ss = 0; ss < 4; ss++) mq.push(intersectLines(ls[(ss + 3) % 4], ls[ss]));
            if (mq.some(function (p) { return !p || !isFinite(p.x) || !isFinite(p.y); })) continue;
            if (!isConvexQuad(mq)) continue;
            var msc = scoreQuad(orderCorners(mq));
            if (msc) { msc.method = 'combined'; mixed.push(msc); }
          }
        }
      }
      scored = scored.concat(mixed);
      scored.sort(function (a, b) { return b.score - a.score; });
      if (!scored.length) return fallback;

      var bestResult = scored[0];
      scored.slice(0, 5).forEach(function (c) {
        var rq = refineByEdges(c.q);
        if (!rq) return;
        var rs = scoreQuad(rq);
        if (rs && rs.score >= c.score - 0.015) {
          rs.method = c.method;
          rs.confidence = Math.max(rs.confidence, rs.score >= c.score - 0.005 ? c.confidence : rs.confidence);
          if (rs.score + 0.008 >= bestResult.score) bestResult = rs;
        }
      });

      if (bestResult.score < 0.42) return fallback;
      var fx = src.width / W, fy = src.height / H;
      return {
        corners: bestResult.q.map(function (p) {
          return { x: Math.max(0, Math.min(src.width, p.x * fx)), y: Math.max(0, Math.min(src.height, p.y * fy)) };
        }),
        detected: true,
        confidence: Math.round(bestResult.confidence * 1000) / 1000
      };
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
    var longest = Math.max(dist(q[1], q[0]), dist(q[2], q[3]), dist(q[3], q[0]), dist(q[2], q[1]));
    var outLong = Math.round(Math.max(MIN_OUT_LONG, Math.min(OUT_LONG, longest)));
    if (rotation % 2) portrait = !portrait;
    return portrait ? { w: Math.round(outLong * A4), h: outLong } : { w: outLong, h: Math.round(outLong * A4) };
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
      cv.warpPerspective(img, dst, M, new cv.Size(W, H), cv.INTER_CUBIC, cv.BORDER_CONSTANT, new cv.Scalar(255, 255, 255, 255));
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

  // Enhanced document: flatten illumination, preserve continuous anti-aliased tones.
  function enhancedDocument(cv, canvas) {
    var mats = [];
    function keep(m) { mats.push(m); return m; }
    try {
      var rgba = keep(cv.imread(canvas));
      var g = keep(new cv.Mat());
      cv.cvtColor(rgba, g, cv.COLOR_RGBA2GRAY);
      var W = g.cols, H = g.rows;

      // Estimate lighting at reduced resolution; the page itself remains full resolution.
      var bs = Math.min(1, 1000 / Math.max(W, H));
      var small = keep(new cv.Mat());
      cv.resize(g, small, new cv.Size(Math.max(1, Math.round(W * bs)), Math.max(1, Math.round(H * bs))), 0, 0, cv.INTER_AREA);
      var k = odd(Math.max(15, Math.max(small.rows, small.cols) / 12));
      var kernel = keep(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(k, k)));
      var bgSmall = keep(new cv.Mat());
      cv.morphologyEx(small, bgSmall, cv.MORPH_CLOSE, kernel);
      cv.GaussianBlur(bgSmall, bgSmall, new cv.Size(0, 0), Math.max(2, k / 5), 0, cv.BORDER_REPLICATE);
      var bg = keep(new cv.Mat());
      cv.resize(bgSmall, bg, new cv.Size(W, H), 0, 0, cv.INTER_LINEAR);
      var norm = keep(new cv.Mat());
      cv.divide(g, bg, norm, 255);

      // Gentle unsharp mask.
      var blur = keep(new cv.Mat());
      cv.GaussianBlur(norm, blur, new cv.Size(0, 0), Math.max(0.8, Math.max(W, H) / 2300), 0, cv.BORDER_REPLICATE);

      var nd = norm.data, bd = blur.data;
      var hist = new Uint32Array(256), count = 0;
      for (var i = 0; i < nd.length; i += 3) { hist[nd[i]]++; count++; }
      function percentile(p) {
        var c = 0;
        for (var v = 0; v < 256; v++) { c += hist[v]; if (c >= count * p) return v; }
        return 255;
      }
      var black = Math.max(20, Math.min(100, percentile(0.015)));
      var white = Math.max(225, Math.min(245, percentile(0.90) - 10));
      var lut = new Uint8Array(256);
      for (i = 0; i < 256; i++) {
        var t = Math.max(0, Math.min(1, (i - black) / (white - black)));
        // Darken ink, retain intermediate tones, and fade faint paper noise to white.
        var v = Math.pow(t, 1.55);
        if (t > 0.82) {
          var u = (t - 0.82) / 0.18;
          v = v + (1 - v) * u * u * (3 - 2 * u);
        }
        lut[i] = Math.round(255 * v);
      }
      var out = new Uint8ClampedArray(W * H * 4);
      for (i = 0; i < nd.length; i++) {
        var v0 = nd[i], delta = v0 - bd[i];
        var sharp = Math.abs(delta) >= 2 ? v0 + 0.55 * delta : v0;
        sharp = sharp < 0 ? 0 : sharp > 255 ? 255 : Math.round(sharp);
        var val = lut[sharp], j = i * 4;
        out[j] = val; out[j + 1] = val; out[j + 2] = val; out[j + 3] = 255;
      }
      canvas.getContext('2d').putImageData(new ImageData(out, W, H), 0, 0);
      return canvas;
    } finally {
      mats.forEach(function (m) { try { m.delete(); } catch (e) {} });
    }
  }

  // filter: 'scan' (enhanced document), 'gray', 'color', 'bw' (strict black and white)
  function applyFilter(cv, canvas, filter) {
    if (filter === 'color') return canvas;
    if (filter !== 'gray' && filter !== 'bw') return enhancedDocument(cv, canvas);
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

      var state = { src: null, corners: null, detected: false, confidence: 0, filter: 'scan', rotation: 0, mode: 'corners',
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
        previewSeq++;
        state.mode = 'corners';
        preview.hidden = true;
        setCornersVisible(true);
        toggle.textContent = 'תצוגה מקדימה';
        hint.textContent = state.detected ? (state.confidence >= AUTO_CONFIDENCE ? 'גררו את הפינות אם צריך, ואשרו את העמוד.' : 'בדקו את הפינות שזוהו, תקנו אותן אם צריך ואשרו את העמוד.') : 'לא זוהו קצוות הדף. גררו את הפינות לקצוות הדף ואשרו.';
        layout();
      }

      var previewSeq = 0;
      async function showPreview(force, automatic) {
        if (state.closed || !state.src || !state.corners) return;
        var seq = ++previewSeq;
        state.mode = 'preview';
        toggle.textContent = 'תיקון פינות';
        hint.textContent = automatic ? 'הדף זוהה ויושר אוטומטית. אפשר לתקן את הפינות, לצלם מחדש או לאשר.' : 'תצוגה מקדימה של העמוד הסרוק.';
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
          return true;
        } catch (e) {
          status.textContent = (e && e.message) || 'העיבוד נכשל.';
          return false;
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
          state.confidence = d.confidence || 0;
          if (d.detected && state.confidence >= AUTO_CONFIDENCE) {
            state.filter = 'scan';
            updateFilterButtons();
            layout();
            var rendered = await showPreview(true, true);
            if (state.closed) return;
            if (!rendered) {
              showCorners();
              status.textContent = 'לא ניתן להציג תצוגה מקדימה. בדקו את הפינות ונסו שוב.';
            }
            setBusy(false);
          } else {
            setBusy(false);
            showCorners();
          }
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
