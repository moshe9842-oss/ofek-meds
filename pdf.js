/* Client-side A4 PDF generation. Resident content stays in memory only. */
(function () {
'use strict';
var MM = 96 / 25.4;
var W = 210 * MM, H = 297 * MM;
var resources = null;

function fetchOk(url) {
  return fetch(url).then(function (r) {
    if (!r.ok) throw new Error('לא ניתן לטעון את משאבי ההדפסה');
    return r;
  });
}
function dataUrl(blob) {
  return new Promise(function (resolve, reject) {
    var reader = new FileReader();
    reader.onload = function () { resolve(reader.result); };
    reader.onerror = function () { reject(reader.error || new Error('read')); };
    reader.readAsDataURL(blob);
  });
}
function loadResources() {
  if (resources) return resources;
  resources = (async function () {
    var link = document.querySelector('link[rel="stylesheet"][href*="styles.css"]');
    var cssUrl = link ? link.href : new URL('./styles.css', location.href).href;
    var css = await (await fetchOk(cssUrl)).text();
    var matches = Array.from(css.matchAll(/url\((['"]?)([^)'"]+)\1\)/g));
    var unique = {};
    matches.forEach(function (m) { unique[m[2]] = true; });
    var map = {};
    await Promise.all(Object.keys(unique).map(async function (u) {
      if (u.indexOf('data:') === 0) { map[u] = u; return; }
      var blob = await (await fetchOk(new URL(u, cssUrl).href)).blob();
      map[u] = await dataUrl(blob);
    }));
    css = css.replace(/url\((['"]?)([^)'"]+)\1\)/g, function (_, q, u) {
      return 'url("' + map[u] + '")';
    });
    var images = {};
    await Promise.all(['ofek', 'lotem', 'gefen', 'elisha'].map(async function (k) {
      var url = new URL('./logos/' + k + '.png', location.href).href;
      images[url] = await dataUrl(await (await fetchOk(url)).blob());
    }));
    return { css: css, images: images };
  })().catch(function (e) { resources = null; throw e; });
  return resources;
}

function timeout(promise, ms, message) {
  return new Promise(function (resolve, reject) {
    var t = setTimeout(function () { reject(new Error(message)); }, ms);
    Promise.resolve(promise).then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
  });
}

function loadImage(src) {
  return new Promise(function (resolve, reject) {
    var img = new Image();
    img.onload = function () { resolve(img); };
    img.onerror = function () { reject(new Error('לא ניתן ליצור את תמונת העמוד')); };
    img.src = src;
  });
}

function sheetFor(stage, source, copy) {
  var sheet = document.createElement('div');
  sheet.className = 'pdf-sheet';
  sheet.dir = 'rtl';
  sheet.lang = 'he';
  sheet.appendChild(source.cloneNode(!!copy));
  stage.appendChild(sheet);
  return sheet;
}

function fits(sheet) {
  var page = sheet.firstElementChild;
  var top = sheet.getBoundingClientRect().top;
  var bottom = top;
  Array.prototype.forEach.call(page.children, function (c) {
    var r = c.getBoundingClientRect();
    if (getComputedStyle(c).display === 'none') return;
    bottom = Math.max(bottom, r.bottom + (parseFloat(getComputedStyle(c).marginBottom) || 0));
  });
  return bottom <= top + H - 8 * MM + 0.75;
}

function getUnits(source) {
  var units = [];
  Array.prototype.forEach.call(source.children, function (c) {
    if (c.matches('table.meds') && c.tBodies.length && c.tBodies[0].rows.length) {
      Array.prototype.forEach.call(c.tBodies[0].rows, function (row) {
        units.push({ kind: 'row', parent: c, node: row });
      });
    } else if (c.matches('.notes') && c.children.length) {
      Array.prototype.forEach.call(c.children, function (n) {
        units.push({ kind: 'note', parent: c, node: n });
      });
    } else units.push({ kind: 'block', node: c });
  });
  return units;
}

function appendUnit(page, u, maps) {
  if (!u.parent) {
    var block = u.node.cloneNode(true);
    page.appendChild(block);
    return block;
  }
  var container = maps.get(u.parent);
  if (!container) {
    container = u.parent.cloneNode(false);
    if (u.kind === 'row') {
      Array.prototype.forEach.call(u.parent.children, function (ch) {
        if (ch.tagName === 'COLGROUP' || ch.tagName === 'THEAD') container.appendChild(ch.cloneNode(true));
      });
      container.appendChild(document.createElement('tbody'));
    }
    page.appendChild(container);
    maps.set(u.parent, container);
  }
  var node = u.node.cloneNode(true);
  (u.kind === 'row' ? container.tBodies[0] : container).appendChild(node);
  return node;
}

// Split exceptionally long individual blocks without dropping any characters.
function splitLongUnit(u, sheet) {
  var page = sheet.firstElementChild;
  var targets = [];
  if (u.node.matches('.status-box')) targets = ['.status-text'];
  else if (u.kind === 'note') targets = ['span'];
  else if (u.kind === 'row') targets = ['td:nth-child(1) > div', 'td:nth-child(2) > div', 'td:nth-child(3) > div', 'td:nth-child(4) > div'];
  var selector = null, longest = 0;
  targets.forEach(function (s) {
    var el = u.node.querySelector(s);
    if (el && el.textContent.length > longest) { selector = s; longest = el.textContent.length; }
  });
  if (!selector || longest < 2) throw new Error('תוכן ארוך מדי לעמוד אחד');
  var original = u.node.querySelector(selector);
  var text = original.textContent;

  function part(start, end) {
    var clone = u.node.cloneNode(true);
    var target = clone.querySelector(selector);
    target.textContent = '';
    var offset = 0;
    function copyRange(src, dest) {
      if (src.nodeType === 3) {
        var a = Math.max(0, start - offset), b = Math.min(src.nodeValue.length, end - offset);
        if (b > a) dest.appendChild(document.createTextNode(src.nodeValue.slice(a, b)));
        offset += src.nodeValue.length;
      } else {
        var el = src === original ? dest : src.cloneNode(false);
        if (src !== original) dest.appendChild(el);
        Array.prototype.forEach.call(src.childNodes, function (ch) { copyRange(ch, el); });
      }
    }
    copyRange(original, target);
    return { kind: u.kind, parent: u.parent, node: clone };
  }

  var lo = 1, hi = text.length - 1, best = 0;
  while (lo <= hi) {
    var mid = Math.floor((lo + hi) / 2);
    appendUnit(page, part(0, mid), new Map());
    if (fits(sheet)) { best = mid; lo = mid + 1; } else hi = mid - 1;
    page.innerHTML = '';
  }
  if (!best) throw new Error('תוכן ארוך מדי לעמוד אחד');
  var cut = best;
  for (var i = best; i > Math.max(1, best - 100); i--) {
    if (/\s/.test(text.charAt(i - 1))) { cut = i; break; }
  }
  var code = text.charCodeAt(cut - 1);
  if (code >= 0xD800 && code <= 0xDBFF && cut > 1) cut--;
  return [part(0, cut), part(cut, text.length)];
}

function paginate(stage, source) {
  var first = sheetFor(stage, source, true);
  if (fits(first)) return [first];
  if (source.classList.contains('psych')) {
    first.firstElementChild.classList.add('psych-compact');
    if (fits(first)) return [first];
    first.firstElementChild.classList.remove('psych-compact');
  }
  first.remove();

  var units = getUnits(source);
  var result = [], current = null, placed = [], maps = null;
  function start() {
    current = sheetFor(stage, source, false);
    result.push(current);
    placed = [];
    maps = new Map();
  }
  function renderCurrent() {
    var page = current.firstElementChild;
    page.innerHTML = '';
    maps = new Map();
    placed.forEach(function (u) { appendUnit(page, u, maps); });
  }
  start();
  while (units.length) {
    var u = units.shift();
    if (!placed.length && u.node.classList.contains('gap')) continue;
    appendUnit(current.firstElementChild, u, maps);
    if (fits(current)) { placed.push(u); continue; }

    if (!placed.length) {
      renderCurrent();
      var parts = splitLongUnit(u, current);
      placed.push(parts[0]);
      renderCurrent();
      start();
      units.unshift(parts[1]);
      continue;
    }

    renderCurrent();
    var carry = [];
    while (placed.length > 1) {
      var last = placed[placed.length - 1].node;
      if (last.classList.contains('lbl') || last.classList.contains('gap') || last.classList.contains('hdr')) {
        carry.unshift(placed.pop());
      } else break;
    }
    renderCurrent();
    start();
    carry = carry.filter(function (c) { return !c.node.classList.contains('gap'); });
    units.unshift(u);
    if (carry.length) units = carry.concat(units);
  }
  if (result.length > 1 && !current.firstElementChild.children.length) {
    current.remove();
    result.pop();
  }
  return result;
}

function canvasBlob(canvas) {
  return new Promise(function (resolve, reject) {
    canvas.toBlob(function (b) {
      if (b) resolve(b); else reject(new Error('לא ניתן ליצור את קובץ ה-PDF'));
    }, 'image/jpeg', 0.94);
  });
}

// Use the browser's own renderer to preserve Hebrew, mixed numbers and RTL.
function adaptExportCss(css) {
  return css.split('html body #pdf-stage').map(function (part, i) {
    return i === 0 ? part : '#pdf-stage#pdf-stage' + part;
  }).join('')
    .split('html body section.page').join('#pdf-stage#pdf-stage section.page');
}

async function rasterize(sheet, res) {
  var clone = sheet.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
  Array.prototype.forEach.call(clone.querySelectorAll('img'), function (img) {
    var absolute = new URL(img.getAttribute('src'), location.href).href;
    if (!res.images[absolute]) throw new Error('לוגו לא זמין להדפסה');
    img.setAttribute('src', res.images[absolute]);
  });

  var ns = 'http://www.w3.org/1999/xhtml';
  var wrapper = document.createElementNS(ns, 'div');
  wrapper.id = 'pdf-stage';
  wrapper.className = 'pdf-export';
  wrapper.setAttribute('dir', 'rtl');
  wrapper.setAttribute('lang', 'he');
  var style = document.createElementNS(ns, 'style');
  style.textContent = res.css;
  wrapper.appendChild(style);
  wrapper.appendChild(clone);

  var scale = 2.5;
  var cw = Math.round(W * scale), ch = Math.round(H * scale);
  // Keep the same html/body ancestors used by the stylesheet selectors.
  // Logos are drawn separately onto the canvas because WebKit can omit them
  // from SVG foreignObject images.
  Array.prototype.forEach.call(clone.querySelectorAll('img'), function (img) {
    img.style.setProperty('visibility', 'hidden', 'important');
  });
  // A standalone div works across browsers. Adapt selectors only for export.
  style.textContent = adaptExportCss(res.css);
  var content = new XMLSerializer().serializeToString(wrapper);
  var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + cw + '" height="' + ch + '">' +
    '<foreignObject x="0" y="0" width="' + cw + '" height="' + ch + '">' +
    '<div xmlns="http://www.w3.org/1999/xhtml" dir="ltr" style="width:' + W + 'px;height:' + H + 'px;transform:scale(' + (cw / W) + ',' + (ch / H) + ');transform-origin:top left">' +
    content + '</div></foreignObject></svg>';
  var img = await timeout(loadImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)), 15000, 'יצירת העמוד ארכה זמן רב מדי');
  var canvas = document.createElement('canvas');
  canvas.width = cw; canvas.height = ch;
  try {
    var ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('לא ניתן ליצור את תמונת העמוד');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);
    // WebKit may omit nested images when drawing SVG foreignObject.
    // Draw the original logos directly onto the canvas as well.
    var base = sheet.getBoundingClientRect();
    var logoImages = Array.prototype.slice.call(sheet.querySelectorAll('img'));
    for (var li = 0; li < logoImages.length; li++) {
      var el = logoImages[li];
      var src = new URL(el.getAttribute('src'), location.href).href;
      var logoImage = await loadImage(res.images[src]);
      var rect = el.getBoundingClientRect();
      var cs = getComputedStyle(el);
      var fit = Math.min(rect.width / logoImage.naturalWidth, rect.height / logoImage.naturalHeight);
      var w = logoImage.naturalWidth * fit, h = logoImage.naturalHeight * fit;
      var x = rect.left - base.left, y = rect.top - base.top;
      var pos = cs.objectPosition || '50% 50%';
      if (pos.indexOf('0%') === 0 || pos.indexOf('left') === 0) {}
      else if (pos.indexOf('100%') === 0 || pos.indexOf('right') === 0) x += rect.width - w;
      else x += (rect.width - w) / 2;
      y += (rect.height - h) / 2;
      ctx.drawImage(logoImage, x*cw/W, y*ch/H, w*cw/W, h*ch/H);
    }
    var blob = await canvasBlob(canvas);
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width: cw, height: ch, text: textBlocks(sheet) };
  } finally {
    canvas.width = 0; canvas.height = 0;
  }
}

function textBlocks(sheet) {
  var out = [];
  var base = sheet.getBoundingClientRect();
  var walker = document.createTreeWalker(sheet, NodeFilter.SHOW_TEXT);
  var node;
  while ((node = walker.nextNode())) {
    var text = node.nodeValue;
    if (!text || !text.trim()) continue;
    var el = node.parentElement;
    if (!el || !el.getClientRects().length || getComputedStyle(el).display === 'none') continue;
    var re = /\S+/g, m;
    while ((m = re.exec(text))) {
      var range = document.createRange();
      range.setStart(node, m.index);
      range.setEnd(node, m.index + m[0].length);
      var rects = range.getClientRects();
      var chars = Array.from(m[0]);
      // PDF text is stored in visual order; readers restore logical RTL order.
      var positions = [], offset = m.index;
      chars.forEach(function (ch) {
        var cr = document.createRange();
        cr.setStart(node, offset);
        cr.setEnd(node, offset + ch.length);
        var crts = cr.getBoundingClientRect();
        positions.push({ ch: ch, x: crts.left, y: crts.top, bottom: crts.bottom, width: crts.width });
        offset += ch.length;
      });
      var lines = [];
      positions.forEach(function (c) {
        var line = lines[lines.length - 1];
        if (!line || Math.abs(line.y - c.y) > 2) {
          line = { y: c.y, bottom: c.bottom, chars: [] };
          lines.push(line);
        }
        line.chars.push(c);
      });
      lines.forEach(function (line) {
        var word = line.chars.map(function (c) { return c.ch; }).join('');
        if (/[\u0590-\u05FF]/.test(word)) {
          line.chars.sort(function (a, b) { return a.x - b.x; });
          word = line.chars.map(function (c) { return c.ch; }).join('');
        }
        var left = Math.min.apply(null, line.chars.map(function (c) { return c.x; }));
        var right = Math.max.apply(null, line.chars.map(function (c) { return c.x + c.width; }));
        out.push({
          text: word,
          x: (left - base.left) / W * 595.2756,
          y: 841.8898 - (line.bottom - base.top) / H * 841.8898,
          size: (parseFloat(getComputedStyle(el).fontSize) || 14) * 0.75,
          width: (right-left) / W * 595.2756
        });
      });
    }
  }
  return out;
}

var encoder = new TextEncoder();
function utf16(s) {
  var hex = '';
  for (var i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0');
  return hex;
}
function num(n) { return (Math.round(n * 100) / 100).toString(); }

// Minimal PDF writer: a full-page image plus an invisible Unicode text layer.
function buildPdf(pages, title) {
  var chunks = [], offsets = [0], length = 0;
  function add(v) {
    var b = typeof v === 'string' ? encoder.encode(v) : v;
    chunks.push(b); length += b.length;
  }
  function obj(id, body) {
    offsets[id] = length;
    add(id + ' 0 obj\n');
    if (Array.isArray(body)) body.forEach(add); else add(body);
    add('\nendobj\n');
  }
  function stream(id, dict, data) {
    var b = typeof data === 'string' ? encoder.encode(data) : data;
    obj(id, ['<< ' + dict + ' /Length ' + b.length + ' >>\nstream\n', b, '\nendstream']);
  }
  add('%PDF-1.5\n');
  add(new Uint8Array([37, 226, 227, 207, 211, 10]));

  obj(1, '<< /Type /Catalog /Pages 2 0 R /Lang (he-IL) >>');
  var kids = pages.map(function (_, i) { return (7 + i * 3) + ' 0 R'; }).join(' ');
  obj(2, '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + kids + '] >>');
  obj(3, '<< /Title <FEFF' + utf16(title) + '> /Producer (Ofek Cardex) >>');

  var chars = new Map();
  pages.forEach(function (p) {
    p.text.forEach(function (t) {
      for (var i = 0; i < t.text.length; i++) {
        var c = t.text.charCodeAt(i);
        if (!chars.has(c)) chars.set(c, chars.size + 1);
      }
    });
  });
  obj(4, '<< /Type /Font /Subtype /Type0 /BaseFont /OfekUnicode /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >>');
  obj(5, '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /OfekUnicode /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 /FontDescriptor << /Type /FontDescriptor /FontName /OfekUnicode /Flags 4 /FontBBox [0 -250 1000 1000] /ItalicAngle 0 /Ascent 900 /Descent -250 /CapHeight 700 /StemV 80 >> >>');

  var entries = Array.from(chars.entries());
  var cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /OfekUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfrange\n';
  // CMap specification requires other ranges... the range is filled below.
  cmap = cmap.replace('1 beginbfrange\n', '');
  for (var i = 0; i < entries.length; i += 100) {
    var group = entries.slice(i, i + 100);
    cmap += group.length + ' beginbfchar\n';
    group.forEach(function (e) {
      cmap += '<' + e[1].toString(16).padStart(4, '0') + '> <' + e[0].toString(16).padStart(4, '0') + '>\n';
    });
    cmap += 'endbfchar\n';
  }
  cmap += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
  stream(6, '', cmap);

  pages.forEach(function (p, i) {
    var id = 7 + i * 3;
    obj(id, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.2756 841.8898] /Resources << /XObject << /Im0 ' + (id + 1) + ' 0 R >> /Font << /F1 4 0 R >> >> /Contents ' + (id + 2) + ' 0 R >>');
    stream(id + 1, '/Type /XObject /Subtype /Image /Width ' + p.width + ' /Height ' + p.height + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', p.bytes);
    var box = p.box || [595.2756, 841.8898, 0, 0];
    var content = 'q\n' + [box[0], 0, 0, box[1], box[2], box[3]].map(num).join(' ') + ' cm\n/Im0 Do\nQ\nBT\n3 Tr\n';
    p.text.forEach(function (t) {
      var encoded = '';
      for (var j = 0; j < t.text.length; j++) encoded += chars.get(t.text.charCodeAt(j)).toString(16).padStart(4, '0');
      content += '/F1 ' + num(t.size) + ' Tf 1 0 0 1 ' + num(t.x) + ' ' + num(t.y) + ' Tm <' + encoded + '> Tj\n';
    });
    content += 'ET\n';
    stream(id + 2, '', content);
  });

  var xref = length;
  add('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n');
  for (var k = 1; k < offsets.length; k++) add(String(offsets[k]).padStart(10, '0') + ' 00000 n \n');
  add('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R /Info 3 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
  return new Blob(chunks, { type: 'application/pdf' });
}

async function generate(html, name, options) {
  options = options || {};
  var stage = document.createElement('div');
  stage.id = 'pdf-stage';
  stage.setAttribute('aria-hidden', 'true');
  stage.dir = 'rtl';
  document.body.appendChild(stage);
  function check() {
    if (options.cancelled && options.cancelled()) {
      var e = new Error('cancelled'); e.name = 'AbortError'; throw e;
    }
  }
  try {
    var res = await timeout(loadResources(), 15000, 'טעינת משאבי ההדפסה ארכה זמן רב מדי');
    check();
    if (document.fonts && document.fonts.load) {
      await timeout(Promise.all([400, 500, 700].map(function (w) {
        return document.fonts.load(w + " 16px 'David Libre'", 'אבג ABC 012');
      })), 10000, 'טעינת הגופן ארכה זמן רב מדי');
    }
    check();
    var holder = document.createElement('div');
    holder.innerHTML = html;
    var sources = Array.prototype.slice.call(holder.querySelectorAll('section.page'));
    var pages = [];
    for (var i = 0; i < sources.length; i++) {
      check();
      var source = sources[i];
      Array.prototype.forEach.call(source.querySelectorAll('.noprint'), function (el) { el.remove(); });
      Array.prototype.forEach.call(source.querySelectorAll('img'), function (img) {
        img.setAttribute('src', new URL(img.getAttribute('src'), location.href).href);
      });
      var sheets = paginate(stage, source);
      for (var j = 0; j < sheets.length; j++) {
        check();
        if (options.progress) options.progress(pages.length + 1);
        pages.push(await rasterize(sheets[j], res));
        sheets[j].remove();
      }
      stage.innerHTML = '';
    }
    check();
    if (!pages.length) throw new Error('אין דפים להדפסה');
    var blob = buildPdf(pages, name.replace(/\.pdf$/i, ''));
    return new File([blob], name, { type: 'application/pdf' });
  } finally {
    stage.remove();
  }
}

window.OFEK_PDF = {
  generate: generate,
  fromImages: function (pages, title) { return buildPdf(pages, title); },
  preload: function () { return loadResources().catch(function () {}); }
};
})();
