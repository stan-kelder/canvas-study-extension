importScripts('popup/jszip.min.js');

// ── Open side panel on icon click ──
chrome.action.onClicked.addListener(function (tab) {
  chrome.sidePanel.open({ windowId: tab.windowId });
});

const CATEGORIES = [
  { key: 'pages',         endpoint: '/pages',            params: '?per_page=100' },
  { key: 'assignments',   endpoint: '/assignments',       params: '?per_page=100&include[]=submission&include[]=rubric_assessment' },
  { key: 'modules',       endpoint: '/modules',           params: '?per_page=100&include[]=items&include[]=content_details' },
  { key: 'files',         endpoint: '/files',             params: '?per_page=100&sort=updated_at&order=desc' },
  { key: 'announcements', endpoint: '/discussion_topics', params: '?per_page=100&only_announcements=true' },
  { key: 'discussions',   endpoint: '/discussion_topics', params: '?per_page=100' },
  { key: 'quizzes',       endpoint: '/quizzes',           params: '?per_page=100' },
];

// ── State ──
let state = {
  phase: 'idle', // idle | scanning-courses | courses-ready | scanning-content | content-ready | downloading | done | error | cancelled
  allCourses: [],
  scannedCourses: [],
  baseUrl: '',
  recentLogs: [],
  progress: { title: '', pct: 0, stats: '' },
  error: null,
};

let abortController = null;
let cancelled = false;
let popupPort = null;

// ── Port communication ──
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'popup') return;
  popupPort = port;
  port.onDisconnect.addListener(() => { popupPort = null; });
  port.onMessage.addListener(handlePopupMessage);
  port.postMessage({ type: 'state-sync', state });
});

function send(msg) {
  if (popupPort) try { popupPort.postMessage(msg); } catch (e) { popupPort = null; }
}

function updateProgress(title, pct, stats) {
  state.progress = { title, pct, stats };
  send({ type: 'progress', title, pct, stats });
}

function addLog(msg, logType) {
  const entry = { msg, logType: logType || 'fetch' };
  state.recentLogs.push(entry);
  if (state.recentLogs.length > 100) state.recentLogs.shift();
  send({ type: 'log', msg, logType: entry.logType });
}

// ── Handle messages from popup ──
function handlePopupMessage(msg) {
  switch (msg.type) {
    case 'fetch-courses':
      state.baseUrl = msg.baseUrl;
      fetchCourses();
      break;
    case 'fetch-content':
      fetchSelectedContent(msg.courseIds);
      break;
    case 'cancel':
      cancelled = true;
      if (abortController) abortController.abort();
      state.phase = 'cancelled';
      send({ type: 'cancelled' });
      break;
  }
}

// ── Utilities ──
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function slugify(t) { return (t || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
function formatSize(b) {
  if (!b) return '';
  if (b < 1024) return b + ' B';
  if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(1) + ' MB';
}

// ── API ──
async function apiFetch(path, retries = 3) {
  let results = [];
  let url = state.baseUrl + '/api/v1' + path;
  while (url) {
    let attempt = 0, resp = null;
    while (attempt < retries) {
      try {
        resp = await fetch(url, { credentials: 'include', signal: abortController.signal });
        if (resp.status === 429) {
          const wait = parseInt(resp.headers.get('Retry-After') || '2', 10);
          addLog('Rate limited, waiting ' + wait + 's...', 'warn');
          await sleep(wait * 1000);
          attempt++; continue;
        }
        break;
      } catch (e) {
        attempt++;
        if (attempt >= retries) throw e;
        await sleep(1000 * attempt);
      }
    }
    if (!resp) return results;
    if (!resp.ok) {
      if (resp.status === 401) throw new Error('Not authenticated — log into Canvas first');
      if (resp.status === 403 || resp.status === 404) return results;
      throw new Error('API error ' + resp.status);
    }
    const data = await resp.json();
    results = results.concat(Array.isArray(data) ? data : [data]);
    const link = resp.headers.get('Link');
    url = null;
    if (link) { const m = link.match(/<([^>]+)>;\s*rel="next"/); if (m) url = m[1]; }
  }
  return results;
}

async function apiFetchSafe(path) {
  try { return await apiFetch(path, 2); } catch (e) { return []; }
}

function extractFileIds(html) {
  if (!html) return [];
  const ids = [], seen = {};
  [/\/files\/(\d+)/g, /data-api-endpoint="[^"]*\/files\/(\d+)"/g, /src="[^"]*\/files\/(\d+)/g].forEach(re => {
    let m; while ((m = re.exec(html)) !== null) { const id = parseInt(m[1], 10); if (!seen[id]) { seen[id] = true; ids.push(id); } }
  });
  return ids;
}

function extractPageSlugs(html) {
  if (!html) return [];
  const slugs = [], seen = {};
  let m; const re = /\/pages\/([a-z0-9][\w-]*)/g;
  while ((m = re.exec(html)) !== null) { if (!seen[m[1]]) { seen[m[1]] = true; slugs.push(m[1]); } }
  return slugs;
}

function extractExternalUrls(modules) {
  const urls = [];
  (modules || []).forEach(mod => (mod.items || []).forEach(item => {
    if (item.external_url) urls.push({ title: item.title || '', url: item.external_url, module: mod.name, type: item.type });
  }));
  return urls;
}

// ── Keepalive alarm (prevents MV3 service worker from being killed) ──
chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm.name === 'keepalive') { /* receiving this is enough to stay alive */ }
});

function startKeepalive() {
  chrome.alarms.create('keepalive', { periodInMinutes: 0.4 }); // every ~24s
}

function stopKeepalive() {
  chrome.alarms.clear('keepalive');
}

// ── Fetch Courses ──
async function fetchCourses() {
  state.phase = 'scanning-courses';
  state.recentLogs = [];
  abortController = new AbortController();
  cancelled = false;
  startKeepalive();
  try {
    updateProgress('connecting', 10, '');
    addLog('Connecting to ' + state.baseUrl + '...');
    const courses = await apiFetch('/courses?per_page=100&enrollment_state=active&include[]=term&include[]=total_students');
    state.allCourses = courses;
    state.phase = 'courses-ready';
    addLog('Found ' + courses.length + ' courses', 'success');
    send({ type: 'courses-ready', courses });
  } catch (e) {
    state.phase = 'error';
    state.error = e.message;
    send({ type: 'error', message: e.message });
    stopKeepalive();
  }
}

// ── Fetch Content (deep scan) ──
async function fetchSelectedContent(courseIds) {
  state.phase = 'scanning-content';
  state.recentLogs = [];
  abortController = new AbortController();
  cancelled = false;
  startKeepalive();

  const selected = state.allCourses.filter(c => courseIds.includes(c.id));
  const STEPS = 10;

  for (let ci = 0; ci < selected.length; ci++) {
    if (cancelled) break;
    const course = selected[ci];
    const cn = course.name || course.course_code || 'Course';
    const pBase = (ci / selected.length) * 95;
    const pStep = 95 / selected.length / STEPS;

    addLog('Starting: ' + cn);

    // 1. Syllabus
    updateProgress('scanning', pBase, (ci + 1) + '/' + selected.length + ' courses');
    addLog('Fetching syllabus...');
    const cd = await apiFetchSafe('/courses/' + course.id + '?include[]=syllabus_body');
    if (cd.length > 0 && cd[0].syllabus_body) course._syllabus = cd[0].syllabus_body;

    // 2. All categories
    updateProgress('scanning', pBase + pStep, (ci + 1) + '/' + selected.length);
    addLog('Fetching pages, assignments, modules, files, quizzes...');
    const results = await Promise.all(CATEGORIES.map(cat =>
      apiFetch('/courses/' + course.id + cat.endpoint + cat.params)
        .then(items => ({ key: cat.key, items }))
        .catch(() => ({ key: cat.key, items: [] }))
    ));
    results.forEach(r => { course[r.key] = r.items; });
    const counts = results.map(r => r.items.length + ' ' + r.key).filter(s => !s.startsWith('0'));
    addLog('Found: ' + counts.join(', '), 'success');

    // 3. Page bodies
    const pages = course.pages || [];
    const pagesByUrl = {};
    pages.forEach(p => { pagesByUrl[p.url] = true; });
    if (pages.length > 0) {
      addLog('Reading ' + pages.length + ' page bodies...');
      updateProgress('reading pages', pBase + pStep * 2, cn);
      for (let pi = 0; pi < pages.length; pi++) {
        if (cancelled) break;
        if (!pages[pi].body) {
          const fp = await apiFetchSafe('/courses/' + course.id + '/pages/' + pages[pi].url);
          if (fp.length > 0 && fp[0].body) pages[pi].body = fp[0].body;
        }
      }
      addLog('Read ' + pages.length + ' pages', 'success');
    }

    // 4. Module pages
    const modules = course.modules || [];
    const modPageSlugs = [];
    modules.forEach(mod => (mod.items || []).forEach(item => {
      if (item.type === 'Page' && item.url) {
        const slug = item.url.split('/pages/').pop();
        if (slug && !pagesByUrl[slug]) modPageSlugs.push({ slug, title: item.title, mod: mod.name });
      }
    }));
    if (modPageSlugs.length > 0) {
      addLog('Following ' + modPageSlugs.length + ' module page links...');
      updateProgress('module pages', pBase + pStep * 3, cn);
      for (const mps of modPageSlugs) {
        if (cancelled) break;
        const mPage = await apiFetchSafe('/courses/' + course.id + '/pages/' + mps.slug);
        if (mPage.length > 0) { mPage[0]._source = 'module:' + mps.mod; pages.push(mPage[0]); pagesByUrl[mps.slug] = true; }
      }
      addLog('Added ' + modPageSlugs.length + ' module pages', 'success');
    }

    // 5. Nested page links
    updateProgress('nested links', pBase + pStep * 4, cn);
    let nested = 0;
    const pageSnapshot = [...pages];
    for (const page of pageSnapshot) {
      if (cancelled) break;
      for (const slug of extractPageSlugs(page.body || '')) {
        if (!pagesByUrl[slug]) {
          const nPage = await apiFetchSafe('/courses/' + course.id + '/pages/' + slug);
          if (nPage.length > 0) { nPage[0]._source = 'linked'; pages.push(nPage[0]); pagesByUrl[slug] = true; nested++; }
        }
      }
    }
    if (nested > 0) addLog('Discovered ' + nested + ' nested pages', 'success');
    course.pages = pages;

    // 6. Assignment details + rubrics
    const assigns = course.assignments || [];
    if (assigns.length > 0) {
      addLog('Fetching ' + assigns.length + ' assignment details + rubrics...');
      updateProgress('assignments', pBase + pStep * 5, cn);
      for (let ai = 0; ai < assigns.length; ai++) {
        if (cancelled) break;
        if (!assigns[ai].description) {
          const fa = await apiFetchSafe('/courses/' + course.id + '/assignments/' + assigns[ai].id + '?include[]=rubric_definition');
          if (fa.length > 0) { assigns[ai].description = fa[0].description || ''; if (fa[0].rubric) assigns[ai].rubric = fa[0].rubric; }
        }
      }
      addLog('Got ' + assigns.length + ' assignment details', 'success');
    }

    // 7. Quiz questions
    const quizzes = course.quizzes || [];
    if (quizzes.length > 0) {
      addLog('Fetching questions for ' + quizzes.length + ' quizzes...');
      updateProgress('quizzes', pBase + pStep * 6, cn);
      for (const quiz of quizzes) {
        if (cancelled) break;
        const qq = await apiFetchSafe('/courses/' + course.id + '/quizzes/' + quiz.id + '/questions?per_page=100');
        if (qq.length > 0) quiz._questions = qq;
      }
      addLog('Got questions for ' + quizzes.length + ' quizzes', 'success');
    }

    // 8. All file folders
    let files = course.files || [];
    const existingFileIds = {};
    files.forEach(f => { existingFileIds[f.id] = true; });
    addLog('Scanning all file folders...');
    updateProgress('file folders', pBase + pStep * 7, cn);
    const folders = await apiFetchSafe('/courses/' + course.id + '/folders?per_page=100');
    let folderFilesFound = 0;
    for (const folder of folders) {
      if (cancelled) break;
      const ff = await apiFetchSafe('/folders/' + folder.id + '/files?per_page=100');
      ff.forEach(f => { if (!existingFileIds[f.id]) { f._folder = folder.full_name || folder.name; files.push(f); existingFileIds[f.id] = true; folderFilesFound++; } });
    }
    if (folderFilesFound > 0) addLog('Found ' + folderFilesFound + ' additional files in subfolders', 'success');

    // 9. Embedded file refs
    updateProgress('embedded files', pBase + pStep * 8, cn);
    const allHtml = [];
    pages.forEach(p => { if (p.body) allHtml.push(p.body); });
    assigns.forEach(a => { if (a.description) allHtml.push(a.description); });
    (course.announcements || []).forEach(a => { if (a.message) allHtml.push(a.message); });
    (course.discussions || []).forEach(d => { if (d.message) allHtml.push(d.message); });
    quizzes.forEach(q => {
      if (q.description) allHtml.push(q.description);
      (q._questions || []).forEach(qq => {
        if (qq.question_text) allHtml.push(qq.question_text);
        (qq.answers || []).forEach(a => { if (a.html) allHtml.push(a.html); });
      });
    });
    if (course._syllabus) allHtml.push(course._syllabus);

    const embeddedIds = [];
    allHtml.forEach(html => extractFileIds(html).forEach(id => {
      if (!existingFileIds[id]) { existingFileIds[id] = true; embeddedIds.push(id); }
    }));

    // 10. Resolve embedded files
    if (embeddedIds.length > 0) {
      addLog('Resolving ' + embeddedIds.length + ' embedded file references...', 'file');
      updateProgress('resolving', pBase + pStep * 9, cn);
      for (const id of embeddedIds) {
        if (cancelled) break;
        const fd = await apiFetchSafe('/files/' + id);
        if (fd.length > 0 && fd[0].url) files.push(fd[0]);
      }
      addLog('Resolved ' + embeddedIds.length + ' embedded files', 'success');
    }

    course.files = files;
    course._externalUrls = extractExternalUrls(modules);
    addLog(cn + ' complete: ' + files.length + ' files total', 'success');
  }

  if (cancelled) {
    state.phase = 'cancelled';
    send({ type: 'cancelled' });
    stopKeepalive();
    return;
  }

  state.scannedCourses = selected;
  state.phase = 'content-ready';
  updateProgress('complete', 100, selected.length + ' courses');
  addLog('All courses scanned. Ready to download.', 'success');
  send({ type: 'content-ready', courses: selected });
  stopKeepalive();
}

// ── Download ZIP ──
async function fetchExtensionFile(path) {
  const url = chrome.runtime.getURL(path);
  const resp = await fetch(url);
  return resp.text();
}

async function handleDownloadZip(items, includeMcp) {
  state.phase = 'downloading';
  cancelled = false;
  startKeepalive();

  const zip = new JSZip();
  const byCourse = {};
  items.forEach(item => {
    const cs = slugify(item.courseName || 'course');
    if (!byCourse[cs]) byCourse[cs] = { courseId: item.courseId, courseName: item.courseName };
    if (!byCourse[cs][item.category]) byCourse[cs][item.category] = [];
    byCourse[cs][item.category].push(item.data);
  });

  const courseMap = {};
  state.allCourses.forEach(c => { courseMap[c.id] = c; });

  updateProgress('packaging content', 2, '');
  addLog('Packaging metadata and content...', 'fetch');

  Object.keys(byCourse).forEach(cs => {
    const cd = byCourse[cs];
    const co = courseMap[cd.courseId] || {};
    zip.file(cs + '/metadata.json', JSON.stringify(cd, null, 2));
    if (co._syllabus) zip.file(cs + '/syllabus.html', '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Syllabus</title></head><body><h1>' + (cd.courseName || '') + ' — Syllabus</h1>' + co._syllabus + '</body></html>');
    (cd.pages || []).forEach(p => {
      if (p.body) zip.file(cs + '/pages/' + slugify(p.title || 'page') + '.html', '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + (p.title || '') + '</title></head><body><h1>' + (p.title || '') + '</h1>' + p.body + '</body></html>');
    });
    (cd.assignments || []).forEach(a => {
      if (a.description) {
        let rub = '';
        if (a.rubric) { rub = '<h2>Rubric</h2><table border=1><tr><th>Criteria</th><th>Points</th></tr>'; a.rubric.forEach(r => { rub += '<tr><td>' + (r.description || '') + '</td><td>' + (r.points || 0) + '</td></tr>'; }); rub += '</table>'; }
        zip.file(cs + '/assignments/' + slugify(a.name || 'assignment') + '.html', '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + (a.name || '') + '</title></head><body><h1>' + (a.name || '') + '</h1><p>Due: ' + (a.due_at || 'none') + ' | Points: ' + (a.points_possible || 0) + '</p>' + a.description + rub + '</body></html>');
      }
    });
    (cd.quizzes || []).forEach(q => {
      if (q._questions && q._questions.length) {
        let qh = '<h1>' + (q.title || 'Quiz') + '</h1><p>Points: ' + (q.points_possible || 0) + '</p>';
        if (q.description) qh += '<div>' + q.description + '</div><hr>';
        q._questions.forEach((qq, idx) => { qh += '<h3>Q' + (idx + 1) + ': ' + (qq.question_name || '') + '</h3><div>' + (qq.question_text || '') + '</div>'; if (qq.answers) { qh += '<ul>'; qq.answers.forEach(a => { qh += '<li>' + (a.text || a.html || '') + '</li>'; }); qh += '</ul>'; } });
        zip.file(cs + '/quizzes/' + slugify(q.title || 'quiz') + '.html', '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + (q.title || '') + '</title></head><body>' + qh + '</body></html>');
      }
    });
    if (co._externalUrls && co._externalUrls.length) zip.file(cs + '/external-links.txt', co._externalUrls.map(u => u.module + ' | ' + u.title + ' | ' + u.url).join('\n'));
  });

  const fileItems = items.filter(i => i.category === 'files' && i.data.url);
  const total = fileItems.length;
  let completed = 0, failed = 0, totalBytes = 0;

  updateProgress('downloading files', total > 0 ? 5 : 85, '0/' + total + ' files');
  addLog('Downloading ' + total + ' files...', 'file');

  for (let i = 0; i < fileItems.length; i++) {
    if (cancelled) break;
    const item = fileItems[i];
    const cs = slugify(item.courseName || 'course');
    const fn = item.data.display_name || item.data.filename || item.data.title || 'file';
    const folder = item.data._folder ? slugify(item.data._folder) + '/' : '';

    updateProgress('downloading', 5 + (i / total) * 80, completed + '/' + total + ' files | ' + formatSize(totalBytes));
    if (i % 10 === 0) addLog('Downloading: ' + fn, 'file');

    try {
      const resp = await fetch(item.data.url, { credentials: 'include' });
      if (resp.ok) {
        const blob = await resp.blob();
        totalBytes += blob.size;
        zip.file(cs + '/files/' + folder + fn, blob);
        completed++;
      } else { failed++; addLog('Failed: ' + fn + ' (' + resp.status + ')', 'error'); }
    } catch (e) { failed++; }
  }

  if (cancelled) {
    state.phase = 'cancelled';
    send({ type: 'cancelled' });
    stopKeepalive();
    return;
  }

  // ── Bundle MCP setup files if requested ──
  if (includeMcp) {
    try {
      addLog('Bundling MCP setup files...', 'fetch');
      const [serverPy, setupSh, setupPs1] = await Promise.all([
        fetchExtensionFile('mcp/server.py'),
        fetchExtensionFile('mcp/setup.sh'),
        fetchExtensionFile('mcp/setup.ps1'),
      ]);
      zip.file('canvas-mcp/server.py', serverPy);
      zip.file('canvas-mcp/setup.sh', setupSh);
      zip.file('canvas-mcp/setup.ps1', setupPs1);
      zip.file('canvas-mcp/README.txt',
        'Canvas MCP Setup\n' +
        '================\n\n' +
        'Step 1 — Unzip this file (double-click canvas-export.zip)\n\n' +
        'Step 2 — Open Cursor, open the terminal, and run:\n\n' +
        '  Mac:\n' +
        '  bash ~/Downloads/canvas-export/canvas-mcp/setup.sh\n\n' +
        '  Windows:\n' +
        '  powershell -ExecutionPolicy Bypass -File "$env:USERPROFILE\\Downloads\\canvas-export\\canvas-mcp\\setup.ps1"\n\n' +
        'Step 3 — Restart Cursor\n\n' +
        'Done! Ask Cursor anything about your courses.\n'
      );
      addLog('MCP setup files bundled', 'success');
    } catch (e) {
      addLog('Could not bundle MCP files: ' + e.message, 'warn');
    }
  }

  addLog('Compressing ZIP (' + formatSize(totalBytes) + ' raw)...', 'fetch');
  updateProgress('compressing', 90, formatSize(totalBytes));

  try {
    const content = await zip.generateAsync({ type: 'uint8array' }, meta => {
      updateProgress('compressing', 90 + (meta.percent / 100) * 9, Math.round(meta.percent) + '%');
    });

    updateProgress('saving', 99, completed + ' files | ' + formatSize(content.length));
    addLog('Saving canvas-export.zip (' + formatSize(content.length) + ')...', 'fetch');

    const base64 = uint8ArrayToBase64(content);
    const dataUrl = 'data:application/zip;base64,' + base64;
    await chrome.downloads.download({ url: dataUrl, filename: 'canvas-export.zip' });

    updateProgress('done', 100, completed + ' files | ' + formatSize(content.length));
    addLog('Saved canvas-export.zip (' + formatSize(content.length) + ')', 'success');

    state.phase = 'done';
    stopKeepalive();
    send({ type: 'download-complete', size: content.length, completed, failed });

    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon-48.png',
      title: 'Canvas Export Complete',
      message: completed + ' files saved to canvas-export.zip',
    });
  } catch (e) {
    addLog('ZIP error: ' + e.message, 'error');
    state.phase = 'error';
    state.error = e.message;
    send({ type: 'error', message: e.message });
    stopKeepalive();
  }
}

function uint8ArrayToBase64(bytes) {
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
