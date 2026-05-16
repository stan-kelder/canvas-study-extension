(function () {
  var $ = function (s) { return document.querySelector(s); };
  var domainInput = $("#canvas-domain");
  var fetchBtn = $("#fetch-btn");
  var progressSection = $("#progress-section");
  var progressTitle = $("#progress-title");
  var progressStats = $("#progress-stats");
  var progressFill = $("#progress-fill");
  var logContainer = $("#log-container");
  var contentEl = $("#content");
  var bottomBar = $("#bottom-bar");
  var selectionCount = $("#selection-count");
  var selectAllBtn = $("#select-all-btn");
  var deselectAllBtn = $("#deselect-all-btn");
  var stepBar = $("#step-bar");
  var backBtn = $("#back-btn");
  var step1 = $("#step-1");
  var step2 = $("#step-2");
  var step3 = $("#step-3");

  function setStep(active) {
    [step1, step2, step3].forEach(function (s, i) {
      s.classList.remove('active', 'done');
      if (i + 1 < active) s.classList.add('done');
      else if (i + 1 === active) s.classList.add('active');
    });
    stepBar.classList.add('visible');
  }
  var headerSubtitle = $("#header-subtitle");
  var cancelBtn = $("#cancel-btn");
  var domainStatus = $("#domain-status") || {};
  var deepScanBar = $("#deep-scan-bar");
  var deepScanBtn = $("#deep-scan-btn");
  var statusBar = $("#status-bar");
  var statusText = $("#status-text");

  function setStatus(msg) {
    statusBar.classList.add('visible');
    statusText.textContent = msg;
  }

  function clearStatus() {
    statusBar.classList.remove('visible');
  }

  var allCourses = [];
  var cancelled = false;

  // ── Connect to background service worker ──
  var port = chrome.runtime.connect({ name: 'popup' });

  port.onMessage.addListener(function (msg) {
    switch (msg.type) {
      case 'state-sync':    restoreState(msg.state); break;
      case 'progress':      showProgress(msg.title, msg.pct, msg.stats); break;
      case 'log':
        appendLog(msg.msg, msg.logType);
        setStatus(msg.msg);
        break;
      case 'courses-ready': onCoursesReady(msg.courses); break;
      case 'content-ready': onContentReady(msg.courses); break;
      case 'error':         showError(msg.message); clearStatus(); break;
      case 'cancelled':     showCancelled(); clearStatus(); break;
      case 'download-complete': showDownloadComplete(msg.size, msg.completed, msg.failed); clearStatus(); break;
    }
  });

  // ── Restore UI when popup opens mid-process ──
  function restoreState(state) {
    allCourses = state.allCourses || [];

    // Replay recent logs
    (state.recentLogs || []).forEach(function (e) { appendLog(e.msg, e.logType); });

    switch (state.phase) {
      case 'scanning-courses':
      case 'scanning-content':
        setStep(1);
        showProgress(state.progress.title, state.progress.pct, state.progress.stats);
        fetchBtn.disabled = true; fetchBtn.textContent = 'Scanning...';
        cancelBtn.style.display = 'inline-block';
        break;

      case 'courses-ready':
        onCoursesReady(state.allCourses);
        break;

      case 'content-ready':
        onContentReady(state.scannedCourses);
        break;

      case 'downloading':
        setStep(3);
        showProgress(state.progress.title, state.progress.pct, state.progress.stats);
        cancelBtn.style.display = 'inline-block';
        break;

      case 'done':
        headerSubtitle.textContent = 'export complete';
        break;

      case 'error':
        showError(state.error);
        break;

      default:
        // idle or cancelled — show empty state, nothing to restore
        break;
    }
  }

  // ── Auto-detect domain ──
  try {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      if (tabs[0] && tabs[0].url) {
        var match = tabs[0].url.match(/https?:\/\/([^\/]*instructure\.com|canvas\.[^\/]+)/i);
        if (match) {
          domainInput.value = match[0];
          domainStatus.classList.add('visible');
          headerSubtitle.textContent = 'connected to ' + match[1];
        }
      }
    });
  } catch (e) {}

  var saved = localStorage.getItem('canvas_exporter_domain');
  if (saved && !domainInput.value) domainInput.value = saved;

  // ── Utilities ──
  function baseUrl() {
    var d = domainInput.value.trim();
    try { return new URL(d.startsWith('http') ? d : 'https://' + d).origin; }
    catch (_) { return 'https://' + d.replace(/\/+$/, '').replace(/^https?:\/\//, ''); }
  }

  function formatSize(bytes) {
    if (!bytes) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  function slugify(text) {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  // ── Progress & Log ──
  function showProgress(title, pct, stats) {
    progressSection.classList.add('visible');
    contentEl.style.display = 'none';
    progressTitle.textContent = title || 'working';
    if (pct !== undefined) progressFill.style.width = pct + '%';
    progressStats.textContent = stats || '';
  }

  function hideProgress() {
    progressSection.classList.remove('visible');
    contentEl.style.display = '';
    progressFill.style.width = '0%';
    logContainer.innerHTML = '';
  }

  function appendLog(msg, logType) {
    var entry = document.createElement('div');
    entry.className = 'log-entry';
    var dot = document.createElement('span');
    dot.className = 'log-dot ' + (logType || 'fetch');
    entry.appendChild(dot);
    var text = document.createElement('span');
    text.textContent = msg;
    entry.appendChild(text);
    logContainer.appendChild(entry);
    logContainer.scrollTop = logContainer.scrollHeight;
    if (logContainer.children.length > 50) logContainer.removeChild(logContainer.firstChild);
  }

  // ── Handlers from background ──
  function onCoursesReady(courses) {
    allCourses = courses;
    fetchBtn.textContent = 'Scan Courses'; fetchBtn.disabled = false;
    cancelBtn.style.display = 'none';
    hideProgress();
    showCourseSelection(courses);
  }

  function onContentReady(courses) {
    setTimeout(hideProgress, 2500);
    headerSubtitle.textContent = courses.length + ' courses ready';
    buildTree(courses);
  }

  function showError(message) {
    fetchBtn.disabled = false; fetchBtn.textContent = 'Scan Courses';
    cancelBtn.style.display = 'none';
    contentEl.innerHTML = '<div class="empty-state"><div class="empty-icon">\u26A0\uFE0F</div><p>' + message + '</p></div>';
    hideProgress();
  }

  function showCancelled() {
    fetchBtn.disabled = false; fetchBtn.textContent = 'Scan Courses';
    cancelBtn.style.display = 'none';
    showProgress('cancelled', 0, '');
    setTimeout(hideProgress, 2000);
  }

  function showDownloadComplete(size, completed, failed) {
    cancelBtn.style.display = 'none';
    var zipBtn = $('#download-zip-btn');
    zipBtn.disabled = false; zipBtn.textContent = 'Download ZIP';
    appendLog('Done! ' + completed + ' files saved' + (failed ? ', ' + failed + ' failed' : ''), 'success');
  }

  // ── Step 1: Course Selection ──
  function showCourseSelection(courses) {
    setStep(1);
    backBtn.style.display = 'none';
    bottomBar.classList.remove('visible');
    headerSubtitle.textContent = courses.length + ' courses found';
    contentEl.innerHTML = '';

    courses.forEach(function (course) {
      var item = document.createElement('div');
      item.className = 'course-select-item';
      var cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = true; cb.dataset.courseId = course.id;
      var info = document.createElement('div');
      info.className = 'course-select-info';
      var name = document.createElement('div');
      name.className = 'course-select-name';
      name.textContent = course.name || course.course_code || 'Unnamed Course';
      var code = document.createElement('div');
      code.className = 'course-select-code';
      code.textContent = course.course_code || '';
      info.appendChild(name);
      info.appendChild(code);
      if (course.term) {
        var term = document.createElement('div');
        term.className = 'course-select-term';
        term.textContent = course.term.name || '';
        info.appendChild(term);
      }
      item.appendChild(cb); item.appendChild(info);
      item.addEventListener('click', function (e) { if (e.target !== cb) cb.checked = !cb.checked; });
      contentEl.appendChild(item);
    });

    fetchBtn.textContent = 'Scan Courses'; fetchBtn.disabled = false;
    deepScanBar.style.display = 'block';
  }

  // ── Tree View ──
  function buildTree(data) {
    var CATEGORIES = [
      { key: 'pages', label: 'Pages', icon: '\u{1F4C4}' },
      { key: 'assignments', label: 'Assignments', icon: '\u{1F4DD}' },
      { key: 'modules', label: 'Modules', icon: '\u{1F4E6}' },
      { key: 'files', label: 'Files', icon: '\u{1F4CE}' },
      { key: 'announcements', label: 'Announcements', icon: '\u{1F4E2}' },
      { key: 'discussions', label: 'Discussions', icon: '\u{1F4AC}' },
      { key: 'quizzes', label: 'Quizzes', icon: '\u2753' },
    ];

    setStep(2);
    backBtn.style.display = 'inline-block';

    contentEl.innerHTML = '';
    data.forEach(function (course) {
      var courseNode = document.createElement('div');
      courseNode.className = 'course-node';
      var header = createNodeHeader({ label: course.name || course.course_code || 'Unnamed', icon: '\u{1F4DA}', className: 'course-header', toggleable: true, checkbox: true });
      courseNode.appendChild(header);
      var children = document.createElement('div');
      children.className = 'children open';
      header.querySelector('.node-toggle').textContent = '\u25BC';
      CATEGORIES.forEach(function (cat) {
        var items = course[cat.key] || [];
        if (items.length === 0) return;
        var catNode = document.createElement('div');
        catNode.className = 'category-node';
        catNode.appendChild(createNodeHeader({ label: cat.label, icon: cat.icon, className: 'category-header', toggleable: true, checkbox: true, count: items.length }));
        var catChildren = document.createElement('div');
        catChildren.className = 'children';
        items.forEach(function (item) {
          var itemNode = document.createElement('div');
          itemNode.className = 'item-node';
          var ih = createNodeHeader({ label: item.title || item.display_name || item.name || item.filename || 'Untitled', icon: '', className: 'item-header', toggleable: false, checkbox: true, size: item.size ? formatSize(item.size) : '' });
          ih._itemData = item; ih._category = cat.key; ih._courseId = course.id; ih._courseName = course.name;
          itemNode.appendChild(ih);
          catChildren.appendChild(itemNode);
        });
        catNode.appendChild(catChildren); children.appendChild(catNode);
      });
      courseNode.appendChild(children); contentEl.appendChild(courseNode);
    });
    bottomBar.classList.add('visible'); updateSelectionCount();
  }

  function createNodeHeader(opts) {
    var h = document.createElement('div');
    h.className = 'node-header ' + (opts.className || '');
    var t = document.createElement('span'); t.className = 'node-toggle'; t.textContent = opts.toggleable ? '\u25B6' : ''; h.appendChild(t);
    if (opts.checkbox) {
      var cb = document.createElement('input'); cb.type = 'checkbox'; cb.className = 'node-checkbox'; cb.checked = true;
      cb.addEventListener('change', function (e) { e.stopPropagation(); h.parentElement.querySelectorAll('.children .node-checkbox').forEach(function (c) { c.checked = cb.checked; }); updateSelectionCount(); });
      h.appendChild(cb);
    }
    if (opts.icon) { var ic = document.createElement('span'); ic.className = 'node-icon'; ic.textContent = opts.icon; h.appendChild(ic); }
    var l = document.createElement('span'); l.className = 'node-label'; l.textContent = opts.label; l.title = opts.label; h.appendChild(l);
    if (opts.count != null) { var c = document.createElement('span'); c.className = 'node-count'; c.textContent = '(' + opts.count + ')'; h.appendChild(c); }
    if (opts.size) { var s = document.createElement('span'); s.className = 'node-size'; s.textContent = opts.size; h.appendChild(s); }
    if (opts.toggleable) {
      h.addEventListener('click', function (e) {
        if (e.target.classList.contains('node-checkbox')) return;
        var cd = h.parentElement.querySelector('.children');
        if (cd) { var open = cd.classList.toggle('open'); t.textContent = open ? '\u25BC' : '\u25B6'; }
      });
    }
    return h;
  }

  function updateSelectionCount() {
    var all = contentEl.querySelectorAll('.item-node .node-checkbox');
    var n = 0; all.forEach(function (cb) { if (cb.checked) n++; });
    selectionCount.textContent = n + ' / ' + all.length + ' selected';
  }

  function getSelectedItems() {
    var sel = [];
    contentEl.querySelectorAll('.item-node .node-header').forEach(function (h) {
      var cb = h.querySelector('.node-checkbox');
      if (cb && cb.checked && h._itemData) sel.push({ courseId: h._courseId, courseName: h._courseName, category: h._category, data: h._itemData });
    });
    return sel;
  }

  // ── Events ──
  deepScanBtn.addEventListener('click', function () {
    var checked = contentEl.querySelectorAll('input[type="checkbox"]:checked');
    var courseIds = Array.from(checked).map(function (cb) { return parseInt(cb.dataset.courseId, 10); });
    if (courseIds.length === 0) return;
    deepScanBar.style.display = 'none';
    cancelBtn.style.display = 'inline-block';
    contentEl.innerHTML = '';
    logContainer.innerHTML = '';
    headerSubtitle.textContent = 'deep scanning ' + courseIds.length + ' courses...';
    port.postMessage({ type: 'fetch-content', courseIds: courseIds });
  });

  fetchBtn.addEventListener('click', function () {
    var domain = domainInput.value.trim();
    if (!domain) { domainInput.focus(); return; }
    localStorage.setItem('canvas_exporter_domain', domain);
    fetchBtn.disabled = true; fetchBtn.textContent = 'Scanning...';
    contentEl.innerHTML = ''; bottomBar.classList.remove('visible'); logContainer.innerHTML = '';
    showProgress('connecting', 10, '');
    port.postMessage({ type: 'fetch-courses', baseUrl: baseUrl() });
  });

  $('#download-zip-btn').addEventListener('click', handleDownloadZip);

  async function handleDownloadZip() {
    var items = getSelectedItems();
    if (items.length === 0) return;
    var zipBtn = $('#download-zip-btn');
    zipBtn.disabled = true; zipBtn.textContent = 'Building...';
    cancelBtn.style.display = 'inline-block';
    setStep(3);
    logContainer.innerHTML = '';
    showProgress('packaging...', 0, '');

    var includeMcp = $('#include-mcp').checked;
    var zip = new JSZip();
    var byCourse = {};
    items.forEach(function (item) {
      var cs = slugify(item.courseName || 'course');
      if (!byCourse[cs]) byCourse[cs] = { courseId: item.courseId, courseName: item.courseName };
      if (!byCourse[cs][item.category]) byCourse[cs][item.category] = [];
      byCourse[cs][item.category].push(item.data);
    });

    var courseMap = {};
    allCourses.forEach(function (c) { courseMap[c.id] = c; });

    appendLog('Packaging metadata and content...', 'fetch');
    showProgress('packaging', 2, '');

    Object.keys(byCourse).forEach(function (cs) {
      var cd = byCourse[cs];
      var co = courseMap[cd.courseId] || {};
      zip.file(cs + '/metadata.json', JSON.stringify(cd, null, 2));
      if (co._syllabus) zip.file(cs + '/syllabus.html', '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Syllabus</title></head><body><h1>' + (cd.courseName || '') + ' — Syllabus</h1>' + co._syllabus + '</body></html>');
      (cd.pages || []).forEach(function (p) {
        if (p.body) zip.file(cs + '/pages/' + slugify(p.title || 'page') + '.html', '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + (p.title || '') + '</title></head><body><h1>' + (p.title || '') + '</h1>' + p.body + '</body></html>');
      });
      (cd.assignments || []).forEach(function (a) {
        if (a.description) {
          var rub = '';
          if (a.rubric) { rub = '<h2>Rubric</h2><table border=1><tr><th>Criteria</th><th>Points</th></tr>'; a.rubric.forEach(function (r) { rub += '<tr><td>' + (r.description || '') + '</td><td>' + (r.points || 0) + '</td></tr>'; }); rub += '</table>'; }
          zip.file(cs + '/assignments/' + slugify(a.name || 'assignment') + '.html', '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + (a.name || '') + '</title></head><body><h1>' + (a.name || '') + '</h1><p>Due: ' + (a.due_at || 'none') + ' | Points: ' + (a.points_possible || 0) + '</p>' + a.description + rub + '</body></html>');
        }
      });
      (cd.quizzes || []).forEach(function (q) {
        if (q._questions && q._questions.length) {
          var qh = '<h1>' + (q.title || 'Quiz') + '</h1><p>Points: ' + (q.points_possible || 0) + '</p>';
          if (q.description) qh += '<div>' + q.description + '</div><hr>';
          q._questions.forEach(function (qq, idx) { qh += '<h3>Q' + (idx + 1) + ': ' + (qq.question_name || '') + '</h3><div>' + (qq.question_text || '') + '</div>'; if (qq.answers) { qh += '<ul>'; qq.answers.forEach(function (a) { qh += '<li>' + (a.text || a.html || '') + '</li>'; }); qh += '</ul>'; } });
          zip.file(cs + '/quizzes/' + slugify(q.title || 'quiz') + '.html', '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + (q.title || '') + '</title></head><body>' + qh + '</body></html>');
        }
      });
      if (co._externalUrls && co._externalUrls.length) zip.file(cs + '/external-links.txt', co._externalUrls.map(function (u) { return u.module + ' | ' + u.title + ' | ' + u.url; }).join('\n'));
    });

    // ── Bundle MCP setup files if requested ──
    if (includeMcp) {
      try {
        appendLog('Bundling MCP setup files...', 'fetch');
        var [serverPy, setupSh, setupPs1] = await Promise.all([
          fetch(chrome.runtime.getURL('mcp/server.py')).then(function (r) { return r.text(); }),
          fetch(chrome.runtime.getURL('mcp/setup.sh')).then(function (r) { return r.text(); }),
          fetch(chrome.runtime.getURL('mcp/setup.ps1')).then(function (r) { return r.text(); }),
        ]);
        zip.file('canvas-mcp/server.py', serverPy);
        zip.file('canvas-mcp/setup.sh', setupSh);
        zip.file('canvas-mcp/setup.ps1', setupPs1);
        zip.file('canvas-mcp/README.txt',
          'Canvas MCP Setup\n================\n\n' +
          'Step 1 — Unzip this file\n\n' +
          'Step 2 — Open terminal and run:\n\n' +
          '  Mac:     bash ~/Downloads/canvas-export/canvas-mcp/setup.sh\n\n' +
          '  Windows: powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\\Downloads\\canvas-export\\canvas-mcp\\setup.ps1"\n\n' +
          'Step 3 — Restart Cursor\n\nDone!\n'
        );
        appendLog('MCP files bundled', 'success');
      } catch (e) {
        appendLog('Could not bundle MCP files: ' + e.message, 'warn');
      }
    }

    var fileItems = items.filter(function (i) { return i.category === 'files' && i.data.url; });
    var total = fileItems.length, completed = 0, failed = 0, totalBytes = 0;

    appendLog('Downloading ' + total + ' files...', 'file');
    showProgress('downloading files', total > 0 ? 5 : 85, '0/' + total + ' files');

    for (var i = 0; i < fileItems.length; i++) {
      if (cancelled) break;
      var item = fileItems[i];
      var cs = slugify(item.courseName || 'course');
      var fn = item.data.display_name || item.data.filename || item.data.title || 'file';
      var folder = item.data._folder ? slugify(item.data._folder) + '/' : '';

      showProgress('downloading', 5 + (i / total) * 80, completed + '/' + total + ' files | ' + formatSize(totalBytes));
      if (i % 10 === 0) appendLog('Downloading: ' + fn, 'file');

      try {
        var resp = await fetch(item.data.url, { credentials: 'include' });
        if (resp.ok) {
          var blob = await resp.blob();
          totalBytes += blob.size;
          zip.file(cs + '/files/' + folder + fn, blob);
          completed++;
        } else { failed++; appendLog('Failed: ' + fn + ' (' + resp.status + ')', 'error'); }
      } catch (e) { failed++; }
    }

    if (cancelled) {
      appendLog('Cancelled.', 'warn');
      showProgress('cancelled', 0, '');
      setTimeout(hideProgress, 2000);
      zipBtn.disabled = false; zipBtn.textContent = 'Download ZIP'; cancelBtn.style.display = 'none';
      return;
    }

    appendLog('Compressing ' + completed + ' files (' + formatSize(totalBytes) + ')...', 'fetch');
    showProgress('compressing', 90, formatSize(totalBytes));
    zipBtn.textContent = 'Zipping...';

    try {
      var content = await zip.generateAsync({ type: 'blob' }, function (meta) {
        showProgress('compressing', 90 + (meta.percent / 100) * 10, Math.round(meta.percent) + '%');
      });
      var url = URL.createObjectURL(content);
      var a = document.createElement('a'); a.href = url; a.download = 'canvas-export.zip'; document.body.appendChild(a); a.click(); URL.revokeObjectURL(url); a.remove();
      appendLog('Saved canvas-export.zip (' + formatSize(content.size) + ')', 'success');
      showProgress('done', 100, completed + ' files | ' + formatSize(content.size));
    } catch (e) {
      appendLog('ZIP error: ' + e.message, 'error');
    }

    zipBtn.disabled = false; zipBtn.textContent = 'Download ZIP'; cancelBtn.style.display = 'none';
  }

  cancelBtn.addEventListener('click', function () {
    cancelled = true;
    port.postMessage({ type: 'cancel' });
  });

  $('#close-btn').addEventListener('click', function () {
    window.close();
  });

  backBtn.addEventListener('click', function () {
    showCourseSelection(allCourses);
  });
  selectAllBtn.addEventListener('click', function () { contentEl.querySelectorAll('.node-checkbox').forEach(function (cb) { cb.checked = true; }); updateSelectionCount(); });
  deselectAllBtn.addEventListener('click', function () { contentEl.querySelectorAll('.node-checkbox').forEach(function (cb) { cb.checked = false; }); updateSelectionCount(); });
})();
