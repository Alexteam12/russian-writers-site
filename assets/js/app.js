const STORAGE_KEYS = {
  users: 'writers_site_users',
  session: 'writers_site_session',
  customWriters: 'writers_site_custom_writers',
  favorites: 'writers_site_favorites_map',
  recent: 'writers_site_recent_map',
  theme: 'writers_site_theme',
  quizBest: 'writers_site_quiz_best_map',
  cloudUpdatedAt: 'writers_site_cloud_updated_at'
};

const seededAdmin = {
  id: 'admin-seeded',
  name: 'Администратор',
  email: 'admin@writers.local',
  password: 'admin123',
  role: 'admin',
  createdAt: new Date().toISOString()
};

const CLOUD_SYNC_URL = 'https://jsonblob.com/api/jsonBlob/019cd1b4-9b9d-7c4d-9a95-835114c0ce73';
const CLOUD_SYNC_KEYS = new Set([
  STORAGE_KEYS.users,
  STORAGE_KEYS.customWriters,
  STORAGE_KEYS.favorites,
  STORAGE_KEYS.recent,
  STORAGE_KEYS.quizBest
]);
let cloudSyncQueue = Promise.resolve();
let cloudSyncMuted = false;

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeCloudPayload(payload) {
  const raw = asObject(payload);
  return {
    version: Number(raw.version) || 1,
    updatedAt: Number(raw.updatedAt) || 0,
    users: Array.isArray(raw.users) ? raw.users : [],
    customWriters: Array.isArray(raw.customWriters) ? raw.customWriters : [],
    favorites: asObject(raw.favorites),
    recent: asObject(raw.recent),
    quizBest: asObject(raw.quizBest)
  };
}

function mergeUniqueArray(primary, secondary, limit = 50) {
  const seen = new Set();
  const merged = [];
  [...primary, ...secondary].forEach(item => {
    const value = String(item || '').trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    merged.push(value);
  });
  return merged.slice(0, limit);
}

function getCloudPayloadFromLocal() {
  return normalizeCloudPayload({
    version: 1,
    updatedAt: Number(localStorage.getItem(STORAGE_KEYS.cloudUpdatedAt) || 0),
    users: readJSON(STORAGE_KEYS.users, []),
    customWriters: readJSON(STORAGE_KEYS.customWriters, []),
    favorites: readJSON(STORAGE_KEYS.favorites, {}),
    recent: readJSON(STORAGE_KEYS.recent, {}),
    quizBest: readJSON(STORAGE_KEYS.quizBest, {})
  });
}

function mergeCloudPayload(localPayload, remotePayload) {
  const local = normalizeCloudPayload(localPayload);
  const remote = normalizeCloudPayload(remotePayload);

  const usersMap = new Map();
  [...remote.users, ...local.users].forEach(user => {
    if (!user || typeof user !== 'object') return;
    const key = String(user.email || user.id || '').trim().toLowerCase();
    if (!key) return;
    usersMap.set(key, user);
  });

  const writersMap = new Map();
  [...remote.customWriters, ...local.customWriters].forEach(writer => {
    if (!writer || typeof writer !== 'object' || !writer.id) return;
    writersMap.set(String(writer.id), writer);
  });

  const favorites = {};
  const recent = {};
  const quizBest = {};

  const favoriteScopes = new Set([...Object.keys(remote.favorites), ...Object.keys(local.favorites)]);
  favoriteScopes.forEach(scope => {
    favorites[scope] = mergeUniqueArray(local.favorites[scope] || [], remote.favorites[scope] || [], 50);
  });

  const recentScopes = new Set([...Object.keys(remote.recent), ...Object.keys(local.recent)]);
  recentScopes.forEach(scope => {
    recent[scope] = mergeUniqueArray(local.recent[scope] || [], remote.recent[scope] || [], 12);
  });

  const quizScopes = new Set([...Object.keys(remote.quizBest), ...Object.keys(local.quizBest)]);
  quizScopes.forEach(scope => {
    quizBest[scope] = Math.max(Number(local.quizBest[scope] || 0), Number(remote.quizBest[scope] || 0));
  });

  return normalizeCloudPayload({
    version: 1,
    updatedAt: Math.max(local.updatedAt || 0, remote.updatedAt || 0, Date.now()),
    users: Array.from(usersMap.values()),
    customWriters: Array.from(writersMap.values()),
    favorites,
    recent,
    quizBest
  });
}

function applyCloudPayloadLocally(payload) {
  const safe = normalizeCloudPayload(payload);
  cloudSyncMuted = true;
  try {
    localStorage.setItem(STORAGE_KEYS.users, JSON.stringify(safe.users));
    localStorage.setItem(STORAGE_KEYS.customWriters, JSON.stringify(safe.customWriters));
    localStorage.setItem(STORAGE_KEYS.favorites, JSON.stringify(safe.favorites));
    localStorage.setItem(STORAGE_KEYS.recent, JSON.stringify(safe.recent));
    localStorage.setItem(STORAGE_KEYS.quizBest, JSON.stringify(safe.quizBest));
    localStorage.setItem(STORAGE_KEYS.cloudUpdatedAt, String(safe.updatedAt || Date.now()));
  } finally {
    cloudSyncMuted = false;
  }
}

async function pushCloudPayload(payload) {
  const response = await fetch(CLOUD_SYNC_URL, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(normalizeCloudPayload(payload))
  });
  if (!response.ok) throw new Error('Cloud push failed');
}

function queueCloudPush() {
  if (cloudSyncMuted) return;
  cloudSyncQueue = cloudSyncQueue
    .then(() => pushCloudPayload(getCloudPayloadFromLocal()))
    .catch(() => {});
}

async function syncCloudData() {
  try {
    const localPayload = getCloudPayloadFromLocal();
    const response = await fetch(CLOUD_SYNC_URL, { method: 'GET', cache: 'no-store' });
    if (!response.ok) {
      queueCloudPush();
      return;
    }

    const remoteJson = await response.json();
    const merged = mergeCloudPayload(localPayload, remoteJson);
    applyCloudPayloadLocally(merged);
    await pushCloudPayload(merged);
  } catch {
    // Keep local mode if cloud is unavailable.
  }
}

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
  if (CLOUD_SYNC_KEYS.has(key)) {
    localStorage.setItem(STORAGE_KEYS.cloudUpdatedAt, String(Date.now()));
    queueCloudPush();
  }
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getUsers() { return readJSON(STORAGE_KEYS.users, []); }
function getSession() { return readJSON(STORAGE_KEYS.session, null); }
function setSession(user) { writeJSON(STORAGE_KEYS.session, user); }
function logout() { localStorage.removeItem(STORAGE_KEYS.session); }
function getCustomWriters() { return readJSON(STORAGE_KEYS.customWriters, []); }
function setCustomWriters(items) { writeJSON(STORAGE_KEYS.customWriters, items); }
function getTheme() { return localStorage.getItem(STORAGE_KEYS.theme) || 'classic'; }
function setTheme(theme) { localStorage.setItem(STORAGE_KEYS.theme, theme); }

function ensureSeedData() {
  const users = getUsers();
  if (!users.some(u => u.email === seededAdmin.email)) {
    users.push(seededAdmin);
    writeJSON(STORAGE_KEYS.users, users);
  }
  if (!readJSON(STORAGE_KEYS.customWriters, null)) {
    writeJSON(STORAGE_KEYS.customWriters, []);
  }
}

function getScopeId() {
  return getSession()?.email || 'guest';
}

function getScopedList(storageKey) {
  const map = readJSON(storageKey, {});
  return Array.isArray(map[getScopeId()]) ? map[getScopeId()] : [];
}

function setScopedList(storageKey, items) {
  const map = readJSON(storageKey, {});
  map[getScopeId()] = items;
  writeJSON(storageKey, map);
}

function getFavoriteIds() {
  return getScopedList(STORAGE_KEYS.favorites);
}

function isFavorite(writerId) {
  return getFavoriteIds().includes(writerId);
}

function toggleFavorite(writerId) {
  const current = getFavoriteIds();
  const next = current.includes(writerId)
    ? current.filter(id => id !== writerId)
    : [writerId, ...current];
  setScopedList(STORAGE_KEYS.favorites, next.slice(0, 50));
}

function getRecentIds() {
  return getScopedList(STORAGE_KEYS.recent);
}

function pushRecent(writerId) {
  const next = [writerId, ...getRecentIds().filter(id => id !== writerId)].slice(0, 12);
  setScopedList(STORAGE_KEYS.recent, next);
}

function getQuizBest() {
  const map = readJSON(STORAGE_KEYS.quizBest, {});
  return Number(map[getScopeId()] || 0);
}

function setQuizBest(score) {
  const map = readJSON(STORAGE_KEYS.quizBest, {});
  map[getScopeId()] = Math.max(Number(map[getScopeId()] || 0), score);
  writeJSON(STORAGE_KEYS.quizBest, map);
}

function getAllWriters() {
  const base = Array.isArray(window.WRITERS_DATA) ? window.WRITERS_DATA : [];
  return [...base, ...getCustomWriters()];
}

function findWriterById(id) {
  return getAllWriters().find(item => item.id === id);
}

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-zа-яё0-9]+/gi, '-')
    .replace(/(^-|-$)/g, '') || `writer-${Date.now()}`;
}

function getWriterImage(writer) {
  if (writer?.imageData) return writer.imageData;
  return `assets/images/writers/${writer?.id}.svg`;
}

function getStartYear(years) {
  const match = String(years || '').match(/\d{3,4}/);
  return match ? Number(match[0]) : 9999;
}

function getUniqueEras() {
  return [...new Set(getAllWriters().map(item => item.era).filter(Boolean))];
}

function getUniqueGenres() {
  return [...new Set(getAllWriters().map(item => item.genre).filter(Boolean))];
}

function getWriterWorksText(writer) {
  return Array.isArray(writer?.works) ? writer.works.join(', ') : '';
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', getTheme());
}

function cycleTheme() {
  const next = getTheme() === 'classic' ? 'night' : 'classic';
  setTheme(next);
  applyTheme();
  document.querySelectorAll('[data-theme-toggle]').forEach(btn => {
    btn.textContent = next === 'classic' ? 'Тёмная тема' : 'Светлая тема';
  });
}

function createWriterCard(writer, compact = false) {
  const favoriteActive = isFavorite(writer.id);
  return `
    <article class="writer-card ${compact ? 'compact' : ''}">
      <div class="writer-cover">
        <img src="${esc(getWriterImage(writer))}" alt="${esc(writer.name)}" onerror="this.onerror=null;this.src='assets/images/ui/library.svg'">
        <button type="button" class="icon-btn favorite-btn ${favoriteActive ? 'active' : ''}" data-favorite="${esc(writer.id)}" aria-label="Добавить в избранное">★</button>
      </div>
      <div class="writer-card-body">
        <h3>${esc(writer.name)}</h3>
        <p>${esc(writer.summary)}</p>
        <div class="writer-meta">
          ${writer.years ? `<span class="chip">${esc(writer.years)}</span>` : ''}
          ${writer.era ? `<span class="chip">${esc(writer.era)}</span>` : ''}
          ${writer.genre ? `<span class="chip">${esc(writer.genre)}</span>` : ''}
        </div>
        <div class="actions">
          <a class="btn accent" href="writer.html?id=${encodeURIComponent(writer.id)}">Открыть историю</a>
        </div>
      </div>
    </article>`;
}

function renderHeader(active = '') {
  ensureSeedData();
  const session = getSession();
  const root = document.getElementById('site-header');
  if (!root) return;

  root.innerHTML = `
    <header class="site-header">
      <div class="container navbar">
        <a class="brand" href="index.html">
          <div class="brand-mark">Л</div>
          <span>История русских писателей</span>
        </a>
        <nav class="nav-links">
          <a class="${active === 'home' ? 'active' : ''}" href="index.html">Главная</a>
          <a class="${active === 'writers' ? 'active' : ''}" href="writers.html">Писатели</a>
          <a class="${active === 'quiz' ? 'active' : ''}" href="quiz.html">Викторина</a>
          <a class="${active === 'about' ? 'active' : ''}" href="about.html">О проекте</a>
          ${session ? `<a class="${active === 'profile' ? 'active' : ''}" href="profile.html">Профиль</a>` : ''}
          ${session?.role === 'admin' ? `<a class="${active === 'admin' ? 'active' : ''}" href="admin.html">Админ</a>` : ''}
        </nav>
        <div class="nav-actions">
          <button class="btn secondary" type="button" data-theme-toggle>${getTheme() === 'classic' ? 'Тёмная тема' : 'Светлая тема'}</button>
          ${session ? `
            <div class="topbar-user">${esc(session.name)}</div>
            <button class="btn accent" id="logoutBtn" type="button">Выйти</button>` : `
            <a class="btn secondary" href="login.html">Вход</a>
            <a class="btn accent" href="register.html">Регистрация</a>`}
        </div>
      </div>
    </header>`;

  document.querySelectorAll('[data-theme-toggle]').forEach(btn => btn.addEventListener('click', cycleTheme));

  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', () => {
      logout();
      window.location.href = 'index.html';
    });
  }
}

function updateStats() {
  const writersCount = getAllWriters().length;
  document.querySelectorAll('[data-writers-count]').forEach(el => el.textContent = writersCount);
  document.querySelectorAll('[data-eras-count]').forEach(el => el.textContent = getUniqueEras().length);
  document.querySelectorAll('[data-favorites-count]').forEach(el => el.textContent = getFavoriteIds().length);
}

function renderFeaturedWriters(limit = 6) {
  const root = document.getElementById('featuredWriters');
  if (!root) return;
  const preferred = ['pushkin', 'tolstoy', 'dostoevsky', 'chekhov', 'bulgakov', 'akhmatova'];
  const map = new Map(getAllWriters().map(item => [item.id, item]));
  const featured = preferred.map(id => map.get(id)).filter(Boolean);
  root.innerHTML = featured.slice(0, limit).map(item => createWriterCard(item)).join('');
  bindFavoriteButtons(root);
}

function renderGallery(limit = 15) {
  const root = document.getElementById('writersGallery');
  if (!root) return;
  root.innerHTML = getAllWriters().slice(0, limit).map(writer => `
    <article class="gallery-card">
      <img src="${esc(getWriterImage(writer))}" alt="${esc(writer.name)}" onerror="this.onerror=null;this.src='assets/images/ui/library.svg'">
      <div>
        <strong>${esc(writer.name)}</strong>
        <span>${esc(writer.era || 'Русская литература')}</span>
      </div>
    </article>
  `).join('');
}

function renderDailyWriter() {
  const root = document.getElementById('dailyWriter');
  if (!root) return;
  const all = getAllWriters();
  if (!all.length) return;
  const now = new Date();
  const seed = Number(`${now.getFullYear()}${now.getMonth() + 1}${now.getDate()}`);
  const writer = all[seed % all.length];
  root.innerHTML = `
    <article class="spotlight-card">
      <div class="spotlight-cover">
        <img src="${esc(getWriterImage(writer))}" alt="${esc(writer.name)}" onerror="this.onerror=null;this.src='assets/images/ui/library.svg'">
      </div>
      <div class="spotlight-body">
        <div class="badge">Автор дня</div>
        <h3>${esc(writer.name)}</h3>
        <p>${esc(writer.summary)}</p>
        <div class="writer-meta">
          ${writer.years ? `<span class="chip">${esc(writer.years)}</span>` : ''}
          ${writer.era ? `<span class="chip">${esc(writer.era)}</span>` : ''}
          ${writer.city ? `<span class="chip">${esc(writer.city)}</span>` : ''}
        </div>
        <div class="actions">
          <a class="btn accent" href="writer.html?id=${encodeURIComponent(writer.id)}">Читать историю</a>
        </div>
      </div>
    </article>`;
}

function renderEraBlocks() {
  const root = document.getElementById('erasOverview');
  if (!root) return;
  const groups = getUniqueEras().map(era => ({
    era,
    items: getAllWriters().filter(item => item.era === era)
  })).sort((a, b) => a.items.length - b.items.length).reverse();

  root.innerHTML = groups.map(group => `
    <article class="feature-card era-card">
      <div class="inline between">
        <h3>${esc(group.era)}</h3>
        <span class="chip">${group.items.length}</span>
      </div>
      <p>${group.items.slice(0, 4).map(item => item.name).join(', ')}${group.items.length > 4 ? ' и другие' : ''}.</p>
    </article>
  `).join('');
}

function renderRecentBlock() {
  const root = document.getElementById('recentWriters');
  const shell = document.getElementById('recentSection');
  if (!root || !shell) return;
  const recent = getRecentIds().map(findWriterById).filter(Boolean);
  if (!recent.length) {
    shell.classList.add('is-hidden');
    return;
  }
  shell.classList.remove('is-hidden');
  root.innerHTML = recent.slice(0, 3).map(item => createWriterCard(item, true)).join('');
  bindFavoriteButtons(root);
}

function bindFavoriteButtons(root = document) {
  root.querySelectorAll('[data-favorite]').forEach(btn => {
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const writerId = btn.dataset.favorite;
      toggleFavorite(writerId);
      refreshFavoritesUI();
    });
  });
}

function refreshFavoritesUI() {
  document.querySelectorAll('[data-favorite]').forEach(btn => {
    const active = isFavorite(btn.dataset.favorite);
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  updateStats();
  renderProfilePage();
}

function renderWritersCatalog() {
  const list = document.getElementById('writersList');
  if (!list) return;

  const search = document.getElementById('searchInput');
  const era = document.getElementById('eraFilter');
  const genre = document.getElementById('genreFilter');
  const sort = document.getElementById('sortFilter');
  const favoritesOnly = document.getElementById('favoritesOnly');
  const resultCount = document.getElementById('catalogCount');
  const randomBtn = document.getElementById('randomWriterBtn');
  const resetBtn = document.getElementById('resetFiltersBtn');

  const all = getAllWriters();
  if (era) {
    era.innerHTML = `<option value="">Все эпохи</option>` + getUniqueEras().map(value => `<option value="${esc(value)}">${esc(value)}</option>`).join('');
  }
  if (genre) {
    genre.innerHTML = `<option value="">Все жанры</option>` + getUniqueGenres().map(value => `<option value="${esc(value)}">${esc(value)}</option>`).join('');
  }

  const apply = () => {
    let data = [...all];
    const query = (search?.value || '').trim().toLowerCase();
    if (query) {
      data = data.filter(item => [item.name, item.summary, item.story, item.era, item.genre, item.city, getWriterWorksText(item)]
        .join(' ')
        .toLowerCase()
        .includes(query));
    }
    if (era?.value) data = data.filter(item => item.era === era.value);
    if (genre?.value) data = data.filter(item => item.genre === genre.value);
    if (favoritesOnly?.checked) data = data.filter(item => isFavorite(item.id));

    if (sort?.value === 'name') data.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    if (sort?.value === 'years-asc') data.sort((a, b) => getStartYear(a.years) - getStartYear(b.years));
    if (sort?.value === 'years-desc') data.sort((a, b) => getStartYear(b.years) - getStartYear(a.years));

    resultCount && (resultCount.textContent = `Найдено: ${data.length}`);
    list.innerHTML = data.length
      ? data.map(item => createWriterCard(item)).join('')
      : `<div class="empty-card">Ничего не найдено. Попробуй изменить фильтры или открыть случайного автора.</div>`;
    bindFavoriteButtons(list);
  };

  [search, era, genre, sort].forEach(el => el?.addEventListener('input', apply));
  [era, genre, sort, favoritesOnly].forEach(el => el?.addEventListener('change', apply));

  randomBtn?.addEventListener('click', () => {
    const allWriters = getAllWriters();
    const writer = allWriters[Math.floor(Math.random() * allWriters.length)];
    if (writer) window.location.href = `writer.html?id=${encodeURIComponent(writer.id)}`;
  });

  resetBtn?.addEventListener('click', () => {
    if (search) search.value = '';
    if (era) era.value = '';
    if (genre) genre.value = '';
    if (sort) sort.value = '';
    if (favoritesOnly) favoritesOnly.checked = false;
    apply();
  });

  apply();
}

function renderRelatedWriters(writer) {
  const related = getAllWriters()
    .filter(item => item.id !== writer.id && (item.era === writer.era || item.genre === writer.genre))
    .slice(0, 3);

  if (!related.length) return '';

  return `
    <section class="detail-related">
      <div class="section-header small">
        <div>
          <h2 class="section-title">Похожие авторы</h2>
          <p class="section-subtitle">Ещё несколько писателей той же эпохи или близкого направления.</p>
        </div>
      </div>
      <div class="writers-grid compact-grid">
        ${related.map(item => createWriterCard(item, true)).join('')}
      </div>
    </section>`;
}

function renderWriterDetail() {
  const root = document.getElementById('writerDetail');
  if (!root) return;

  const all = getAllWriters();
  const id = new URLSearchParams(window.location.search).get('id');
  const writer = all.find(item => item.id === id) || all[0];
  if (!writer) return;
  pushRecent(writer.id);
  document.title = `${writer.name} — История русских писателей`;

  const index = all.findIndex(item => item.id === writer.id);
  const prev = all[index - 1];
  const next = all[index + 1];
  const works = Array.isArray(writer.works) ? writer.works : [];

  root.innerHTML = `
    <section class="detail-shell">
      <div class="detail-grid">
        <div class="detail-cover">
          <img src="${esc(getWriterImage(writer))}" alt="${esc(writer.name)}" onerror="this.onerror=null;this.src='assets/images/ui/library.svg'">
          <div class="quote-card">
            <blockquote>«${esc(writer.summary)}»</blockquote>
          </div>
        </div>
        <div class="detail-head" id="detailReadable">
          <div class="detail-toolbar">
            <button type="button" class="btn secondary" id="writerFavoriteBtn" data-favorite="${esc(writer.id)}">${isFavorite(writer.id) ? '★ В избранном' : '☆ В избранное'}</button>
            <button type="button" class="btn secondary" id="copyWriterLink">Скопировать ссылку</button>
            <div class="font-controls">
              <button type="button" class="icon-btn" id="fontDown">A−</button>
              <button type="button" class="icon-btn" id="fontUp">A+</button>
            </div>
          </div>
          <h1>${esc(writer.name)}</h1>
          <div class="writer-meta">
            ${writer.years ? `<span class="chip">${esc(writer.years)}</span>` : ''}
            ${writer.era ? `<span class="chip">${esc(writer.era)}</span>` : ''}
            ${writer.genre ? `<span class="chip">${esc(writer.genre)}</span>` : ''}
            ${writer.city ? `<span class="chip">${esc(writer.city)}</span>` : ''}
          </div>
          <p class="lead">${esc(writer.story)}</p>
          <div class="kv">
            <div><span>Эпоха</span><strong>${esc(writer.era || '—')}</strong></div>
            <div><span>Связанные места</span><strong>${esc(writer.city || '—')}</strong></div>
          </div>
          <div class="timeline">
            <article class="timeline-item">
              <h3>Ключевые произведения</h3>
              <ul>${works.map(work => `<li>${esc(work)}</li>`).join('')}</ul>
            </article>
            <article class="timeline-item">
              <h3>Почему этот автор важен</h3>
              <p>${esc(writer.summary)}</p>
            </article>
          </div>
          <div class="detail-nav">
            ${prev ? `<a class="btn secondary" href="writer.html?id=${encodeURIComponent(prev.id)}">← ${esc(prev.name)}</a>` : '<span></span>'}
            ${next ? `<a class="btn accent" href="writer.html?id=${encodeURIComponent(next.id)}">${esc(next.name)} →</a>` : ''}
          </div>
        </div>
      </div>
      ${renderRelatedWriters(writer)}
    </section>`;

  bindFavoriteButtons(root);
  const favoriteBtn = document.getElementById('writerFavoriteBtn');
  favoriteBtn?.addEventListener('click', () => {
    favoriteBtn.textContent = isFavorite(writer.id) ? '★ В избранном' : '☆ В избранное';
  });

  const copyBtn = document.getElementById('copyWriterLink');
  copyBtn?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      copyBtn.textContent = 'Ссылка скопирована';
      setTimeout(() => { copyBtn.textContent = 'Скопировать ссылку'; }, 1400);
    } catch {
      copyBtn.textContent = 'Не удалось скопировать';
      setTimeout(() => { copyBtn.textContent = 'Скопировать ссылку'; }, 1400);
    }
  });

  const readable = document.getElementById('detailReadable');
  let fontSize = 1;
  document.getElementById('fontUp')?.addEventListener('click', () => {
    fontSize = Math.min(1.25, fontSize + 0.05);
    readable.style.setProperty('--detail-font-scale', fontSize);
  });
  document.getElementById('fontDown')?.addEventListener('click', () => {
    fontSize = Math.max(0.9, fontSize - 0.05);
    readable.style.setProperty('--detail-font-scale', fontSize);
  });

  refreshFavoritesUI();
}

function showAlert(el, text, type = 'success') {
  if (!el) return;
  el.className = `alert show ${type}`;
  el.textContent = text;
}

function setupAuthForms() {
  const regForm = document.getElementById('registerForm');
  const loginForm = document.getElementById('loginForm');

  regForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const alert = document.getElementById('registerAlert');
    const fd = new FormData(regForm);
    const name = String(fd.get('name') || '').trim();
    const email = String(fd.get('email') || '').trim().toLowerCase();
    const password = String(fd.get('password') || '');
    const confirm = String(fd.get('confirm') || '');

    if (!name || !email || !password) return showAlert(alert, 'Заполни все поля.', 'error');
    if (password.length < 6) return showAlert(alert, 'Пароль должен быть не короче 6 символов.', 'error');
    if (password !== confirm) return showAlert(alert, 'Пароли не совпадают.', 'error');

    const users = getUsers();
    if (users.some(user => user.email === email)) return showAlert(alert, 'Пользователь с таким email уже существует.', 'error');

    const user = { id: `user-${Date.now()}`, name, email, password, role: 'user', createdAt: new Date().toISOString() };
    users.push(user);
    writeJSON(STORAGE_KEYS.users, users);
    setSession({ id: user.id, name: user.name, email: user.email, role: user.role });
    showAlert(alert, 'Аккаунт создан. Переходим в каталог...', 'success');
    setTimeout(() => { window.location.href = 'writers.html'; }, 700);
  });

  loginForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const alert = document.getElementById('loginAlert');
    const fd = new FormData(loginForm);
    const email = String(fd.get('email') || '').trim().toLowerCase();
    const password = String(fd.get('password') || '');
    const user = getUsers().find(item => item.email === email && item.password === password);
    if (!user) return showAlert(alert, 'Неверный email или пароль.', 'error');
    setSession({ id: user.id, name: user.name, email: user.email, role: user.role });
    showAlert(alert, `Добро пожаловать, ${user.name}.`, 'success');
    setTimeout(() => {
      window.location.href = user.role === 'admin' ? 'admin.html' : 'profile.html';
    }, 700);
  });
}

function guardAdminPage() {
  const adminRoot = document.getElementById('adminPage');
  if (!adminRoot) return;
  const session = getSession();
  if (!session || session.role !== 'admin') {
    window.location.href = 'login.html';
  }
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function setupAdminPage() {
  const form = document.getElementById('writerAdminForm');
  const list = document.getElementById('adminWriterList');
  if (!form || !list) return;

  const editIdInput = document.getElementById('writerEditId');
  const submitBtn = document.getElementById('writerSubmitBtn');
  const cancelEditBtn = document.getElementById('writerCancelEditBtn');
  const preview = document.getElementById('uploadPreview');
  const imageInput = document.getElementById('writerImage');
  const adminAlert = document.getElementById('adminAlert');
  const adminDataAlert = document.getElementById('adminDataAlert');

  const usersList = document.getElementById('adminUsersList');
  const usersCount = document.getElementById('usersCount');
  const adminsCount = document.getElementById('adminsCount');
  const favoritesTotalCount = document.getElementById('favoritesTotalCount');
  const recentTotalCount = document.getElementById('recentTotalCount');
  const quizRecordsCount = document.getElementById('quizRecordsCount');

  const countMapEntries = (map) => Object.values(map || {}).reduce((sum, value) => sum + (Array.isArray(value) ? value.length : 0), 0);

  const resetWriterForm = () => {
    form.reset();
    if (editIdInput) editIdInput.value = '';
    if (submitBtn) submitBtn.textContent = 'Добавить в каталог';
    if (cancelEditBtn) cancelEditBtn.classList.add('is-hidden');
    if (preview) preview.innerHTML = '';
  };

  const fillWriterForm = (writer) => {
    if (!writer) return;
    form.elements.name.value = writer.name || '';
    form.elements.years.value = writer.years || '';
    form.elements.genre.value = writer.genre || '';
    form.elements.era.value = writer.era || '';
    form.elements.city.value = writer.city || '';
    form.elements.summary.value = writer.summary || '';
    form.elements.story.value = writer.story || '';
    form.elements.works.value = Array.isArray(writer.works) ? writer.works.join(', ') : '';
    if (editIdInput) editIdInput.value = writer.id;
    if (submitBtn) submitBtn.textContent = 'Сохранить изменения';
    if (cancelEditBtn) cancelEditBtn.classList.remove('is-hidden');
    if (preview) {
      preview.innerHTML = writer.imageData
        ? `<img src="${esc(writer.imageData)}" alt="Превью портрета">`
        : '';
    }
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const refreshAdminStats = () => {
    const users = getUsers();
    if (usersCount) usersCount.textContent = users.length;
    if (adminsCount) adminsCount.textContent = users.filter(user => user.role === 'admin').length;

    const favoritesMap = readJSON(STORAGE_KEYS.favorites, {});
    const recentMap = readJSON(STORAGE_KEYS.recent, {});
    const quizMap = readJSON(STORAGE_KEYS.quizBest, {});

    if (favoritesTotalCount) favoritesTotalCount.textContent = countMapEntries(favoritesMap);
    if (recentTotalCount) recentTotalCount.textContent = countMapEntries(recentMap);
    if (quizRecordsCount) quizRecordsCount.textContent = Object.keys(quizMap || {}).length;
  };

  const renderUsers = () => {
    if (!usersList) return;
    const users = [...getUsers()].sort((a, b) => {
      if (a.role === b.role) return String(a.name || '').localeCompare(String(b.name || ''), 'ru');
      return a.role === 'admin' ? -1 : 1;
    });

    usersList.innerHTML = users.map(user => `
      <div class="admin-item">
        <div class="admin-item-main">
          <strong>${esc(user.name || 'Без имени')}</strong>
          <span>${esc(user.email)} · ${user.role === 'admin' ? 'Администратор' : 'Пользователь'}</span>
        </div>
        <div class="admin-item-actions">
          ${user.id === seededAdmin.id
            ? '<span class="chip">Системный админ</span>'
            : `
              <button class="btn secondary tiny" type="button" data-user-role="${esc(user.id)}">${user.role === 'admin' ? 'Сделать пользователем' : 'Сделать админом'}</button>
              <button class="btn secondary tiny" type="button" data-user-reset="${esc(user.id)}">Сбросить пароль</button>
              <button class="btn danger tiny" type="button" data-user-remove="${esc(user.id)}">Удалить</button>`}
        </div>
      </div>`).join('');

    usersList.querySelectorAll('[data-user-role]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.userRole;
        const session = getSession();
        const usersData = getUsers();
        const target = usersData.find(user => user.id === id);
        if (!target) return;

        if (session?.id === id && target.role === 'admin') {
          showAlert(adminDataAlert, 'Нельзя снять права администратора с текущего аккаунта.', 'error');
          return;
        }

        target.role = target.role === 'admin' ? 'user' : 'admin';
        writeJSON(STORAGE_KEYS.users, usersData);
        showAlert(adminDataAlert, 'Роль пользователя обновлена.', 'success');
        renderUsers();
        refreshAdminStats();
      });
    });

    usersList.querySelectorAll('[data-user-reset]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.userReset;
        const usersData = getUsers();
        const target = usersData.find(user => user.id === id);
        if (!target) return;

        const nextPassword = `${target.role === 'admin' ? 'admin' : 'user'}12345`;
        target.password = nextPassword;
        writeJSON(STORAGE_KEYS.users, usersData);
        showAlert(adminDataAlert, `Пароль обновлён для ${target.email}: ${nextPassword}`, 'success');
      });
    });

    usersList.querySelectorAll('[data-user-remove]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.userRemove;
        const session = getSession();
        if (session?.id === id) {
          showAlert(adminDataAlert, 'Нельзя удалить текущий аккаунт администратора.', 'error');
          return;
        }

        const usersData = getUsers().filter(user => user.id !== id);
        writeJSON(STORAGE_KEYS.users, usersData);
        showAlert(adminDataAlert, 'Пользователь удалён.', 'success');
        renderUsers();
        refreshAdminStats();
      });
    });
  };

  const renderWriters = () => {
    const searchValue = String(document.getElementById('adminSearch')?.value || '').trim().toLowerCase();
    const items = getAllWriters().filter(item => !searchValue || [item.name, item.era, item.genre].join(' ').toLowerCase().includes(searchValue));
    const baseIds = new Set((window.WRITERS_DATA || []).map(item => item.id));

    list.innerHTML = items.map(item => `
      <div class="admin-item">
        <div class="inline admin-item-main">
          <img class="mini-avatar" src="${esc(getWriterImage(item))}" alt="${esc(item.name)}" onerror="this.onerror=null;this.src='assets/images/ui/library.svg'">
          <div>
            <strong>${esc(item.name)}</strong>
            <span>${esc(item.years || 'Без дат')} · ${esc(item.era || 'Без эпохи')}</span>
          </div>
        </div>
        ${baseIds.has(item.id)
          ? '<span class="chip">Встроенный</span>'
          : `<div class="admin-item-actions">
              <button class="btn secondary tiny" type="button" data-edit="${esc(item.id)}">Редактировать</button>
              <button class="btn danger tiny" type="button" data-remove="${esc(item.id)}">Удалить</button>
            </div>`}
      </div>`).join('');

    list.querySelectorAll('[data-remove]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.remove;
        setCustomWriters(getCustomWriters().filter(item => item.id !== id));
        if (editIdInput?.value === id) resetWriterForm();
        renderWriters();
        refreshAdminStats();
        updateStats();
      });
    });

    list.querySelectorAll('[data-edit]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.edit;
        const writer = getCustomWriters().find(item => item.id === id);
        fillWriterForm(writer);
      });
    });

    const customCount = getCustomWriters().length;
    const customStat = document.getElementById('customCount');
    const totalStat = document.getElementById('totalCount');
    if (customStat) customStat.textContent = customCount;
    if (totalStat) totalStat.textContent = getAllWriters().length;
  };

  const renderAll = () => {
    renderWriters();
    renderUsers();
    refreshAdminStats();
    updateStats();
  };

  document.getElementById('adminSearch')?.addEventListener('input', renderWriters);
  document.getElementById('clearCustomBtn')?.addEventListener('click', () => {
    setCustomWriters([]);
    resetWriterForm();
    renderAll();
    showAlert(adminAlert, 'Пользовательские записи удалены.', 'success');
  });

  cancelEditBtn?.addEventListener('click', resetWriterForm);

  document.getElementById('exportAdminDataBtn')?.addEventListener('click', () => {
    const payload = {
      version: 2,
      exportedAt: new Date().toISOString(),
      users: getUsers(),
      customWriters: getCustomWriters(),
      favorites: readJSON(STORAGE_KEYS.favorites, {}),
      recent: readJSON(STORAGE_KEYS.recent, {}),
      quizBest: readJSON(STORAGE_KEYS.quizBest, {})
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `writers-admin-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
    showAlert(adminDataAlert, 'Резервная копия выгружена.', 'success');
  });

  const importInput = document.getElementById('importAdminDataInput');
  document.getElementById('importAdminDataBtn')?.addEventListener('click', () => importInput?.click());

  importInput?.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    try {
      const raw = await file.text();
      const data = JSON.parse(raw);
      if (!Array.isArray(data.users) || !Array.isArray(data.customWriters)) {
        throw new Error('Некорректный формат файла');
      }

      writeJSON(STORAGE_KEYS.users, data.users);
      writeJSON(STORAGE_KEYS.customWriters, data.customWriters);
      writeJSON(STORAGE_KEYS.favorites, data.favorites && typeof data.favorites === 'object' ? data.favorites : {});
      writeJSON(STORAGE_KEYS.recent, data.recent && typeof data.recent === 'object' ? data.recent : {});
      writeJSON(STORAGE_KEYS.quizBest, data.quizBest && typeof data.quizBest === 'object' ? data.quizBest : {});
      ensureSeedData();

      renderAll();
      showAlert(adminDataAlert, 'Данные успешно импортированы.', 'success');
    } catch {
      showAlert(adminDataAlert, 'Не удалось импортировать файл: проверь JSON.', 'error');
    } finally {
      importInput.value = '';
    }
  });

  document.getElementById('clearActivityDataBtn')?.addEventListener('click', () => {
    writeJSON(STORAGE_KEYS.favorites, {});
    writeJSON(STORAGE_KEYS.recent, {});
    writeJSON(STORAGE_KEYS.quizBest, {});
    renderAll();
    showAlert(adminDataAlert, 'История активности и результаты викторины очищены.', 'success');
  });

  document.getElementById('restoreAdminSeedBtn')?.addEventListener('click', () => {
    ensureSeedData();
    renderAll();
    showAlert(adminDataAlert, 'Системный админ восстановлен.', 'success');
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(form);
    const name = String(fd.get('name') || '').trim();
    const years = String(fd.get('years') || '').trim();
    const genre = String(fd.get('genre') || '').trim();
    const era = String(fd.get('era') || '').trim();
    const city = String(fd.get('city') || '').trim();
    const summary = String(fd.get('summary') || '').trim();
    const story = String(fd.get('story') || '').trim();
    const works = String(fd.get('works') || '').split(',').map(item => item.trim()).filter(Boolean);
    const imageFile = fd.get('image');

    if (!name || !summary || !story) {
      showAlert(adminAlert, 'Нужно заполнить имя, краткое описание и историю.', 'error');
      return;
    }

    const custom = getCustomWriters();
    const editId = String(editIdInput?.value || '');
    const existing = custom.find(item => item.id === editId);
    const id = editId || `${slugify(name)}-${Date.now().toString().slice(-5)}`;

    let imageData = existing?.imageData || '';
    if (imageFile instanceof File && imageFile.size) {
      imageData = await fileToDataUrl(imageFile);
    }

    const payload = { id, name, years, genre, era, city, summary, story, works, imageData };

    if (editId) {
      const index = custom.findIndex(item => item.id === editId);
      if (index >= 0) custom[index] = payload;
      showAlert(adminAlert, 'Изменения сохранены.', 'success');
    } else {
      custom.unshift(payload);
      showAlert(adminAlert, 'Писатель добавлен в каталог.', 'success');
    }

    setCustomWriters(custom);
    resetWriterForm();
    renderAll();
  });

  imageInput?.addEventListener('change', async () => {
    const file = imageInput.files?.[0];
    if (!preview) return;
    if (!file) {
      preview.innerHTML = '';
      return;
    }
    const dataUrl = await fileToDataUrl(file);
    preview.innerHTML = `<img src="${esc(dataUrl)}" alt="Превью портрета">`;
  });

  resetWriterForm();
  renderAll();
}

function renderProfilePage() {
  const root = document.getElementById('profileRoot');
  if (!root) return;
  const session = getSession();
  if (!session) {
    root.innerHTML = `
      <section class="auth-card profile-guest">
        <h2>Профиль недоступен</h2>
        <p>Войди в аккаунт, чтобы собирать избранное, хранить свои подборки и видеть историю просмотров.</p>
        <div class="actions">
          <a class="btn accent" href="login.html">Войти</a>
          <a class="btn secondary" href="register.html">Регистрация</a>
        </div>
      </section>`;
    return;
  }

  const favorites = getFavoriteIds().map(findWriterById).filter(Boolean);
  const recent = getRecentIds().map(findWriterById).filter(Boolean);
  const bestQuiz = getQuizBest();

  root.innerHTML = `
    <section class="profile-hero detail-shell">
      <div class="profile-top">
        <div>
          <div class="badge">Личный профиль</div>
          <h1 class="section-title">${esc(session.name)}</h1>
          <p class="section-subtitle">Собирай любимых авторов, возвращайся к недавно открытым биографиям и проходи литературную викторину.</p>
        </div>
        <div class="profile-stats">
          <article class="stat-card"><strong>${favorites.length}</strong><span>в избранном</span></article>
          <article class="stat-card"><strong>${recent.length}</strong><span>недавно открыто</span></article>
          <article class="stat-card"><strong>${bestQuiz}/10</strong><span>лучший результат</span></article>
        </div>
      </div>
    </section>

    <section class="section compact-section">
      <div class="section-header">
        <div>
          <h2 class="section-title">Избранные писатели</h2>
          <p class="section-subtitle">Твоя персональная подборка любимых авторов.</p>
        </div>
      </div>
      <div class="writers-grid" id="profileFavorites">${favorites.length ? favorites.map(item => createWriterCard(item, true)).join('') : '<div class="empty-card">Пока пусто. Добавляй авторов в избранное прямо из каталога.</div>'}</div>
    </section>

    <section class="section compact-section">
      <div class="section-header">
        <div>
          <h2 class="section-title">Недавно просмотренные</h2>
          <p class="section-subtitle">Быстрый путь назад к тем биографиям, которые ты уже открывал.</p>
        </div>
      </div>
      <div class="writers-grid compact-grid" id="profileRecent">${recent.length ? recent.map(item => createWriterCard(item, true)).join('') : '<div class="empty-card">Здесь появятся писатели, которых ты откроешь на страницах биографий.</div>'}</div>
    </section>`;

  bindFavoriteButtons(root);
}

function shuffle(items) {
  const array = [...items];
  for (let i = array.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

function randomOtherWriters(correctId, count = 3) {
  return shuffle(getAllWriters().filter(item => item.id !== correctId)).slice(0, count);
}

function generateQuizQuestions(count = 10) {
  const writers = shuffle(getAllWriters()).slice(0, count);
  return writers.map((writer, index) => {
    if (index % 3 === 0 && Array.isArray(writer.works) && writer.works.length) {
      const work = writer.works[0];
      const options = shuffle([writer, ...randomOtherWriters(writer.id, 3)]).map(item => item.name);
      return {
        question: `Кому принадлежит произведение «${work}»?`,
        options,
        correct: options.indexOf(writer.name),
        explanation: `${writer.name} — автор произведения «${work}».`
      };
    }

    if (index % 3 === 1) {
      const eras = shuffle([...new Set(getAllWriters().map(item => item.era).filter(Boolean))]).slice(0, 4);
      if (!eras.includes(writer.era)) eras[0] = writer.era;
      const options = shuffle(eras);
      return {
        question: `К какой эпохе относится ${writer.name}?`,
        options,
        correct: options.indexOf(writer.era),
        explanation: `${writer.name} относится к направлению «${writer.era}».`
      };
    }

    const options = shuffle([writer, ...randomOtherWriters(writer.id, 3)]).map(item => item.city || '—');
    return {
      question: `Какие места связаны с жизнью ${writer.name}?`,
      options,
      correct: options.indexOf(writer.city || '—'),
      explanation: `Для ${writer.name} важны места: ${writer.city || '—'}.`
    };
  });
}

function renderQuizPage() {
  const root = document.getElementById('quizRoot');
  if (!root) return;

  const questions = generateQuizQuestions(10);
  root.innerHTML = `
    <section class="detail-shell">
      <div class="section-header">
        <div>
          <div class="badge">Литературная викторина</div>
          <h1 class="section-title">Проверь знание русских писателей</h1>
          <p class="section-subtitle">10 вопросов по эпохам, произведениям и ключевым биографическим фактам.</p>
        </div>
        <div class="quiz-best">Лучший результат: <strong>${getQuizBest()}/10</strong></div>
      </div>
      <form class="quiz-form" id="quizForm">
        ${questions.map((item, index) => `
          <article class="quiz-card">
            <h3>${index + 1}. ${esc(item.question)}</h3>
            <div class="quiz-options">
              ${item.options.map((option, optionIndex) => `
                <label class="quiz-option">
                  <input type="radio" name="q${index}" value="${optionIndex}">
                  <span>${esc(option)}</span>
                </label>`).join('')}
            </div>
            <div class="quiz-explanation" id="quizExp${index}"></div>
          </article>`).join('')}
        <div class="actions">
          <button class="btn accent" type="submit">Проверить ответы</button>
          <a class="btn secondary" href="quiz.html">Новая викторина</a>
        </div>
        <div class="alert" id="quizAlert"></div>
      </form>
    </section>`;

  document.getElementById('quizForm')?.addEventListener('submit', (event) => {
    event.preventDefault();
    let score = 0;
    questions.forEach((item, index) => {
      const selected = document.querySelector(`input[name="q${index}"]:checked`);
      const explanation = document.getElementById(`quizExp${index}`);
      const selectedValue = selected ? Number(selected.value) : -1;
      const correct = selectedValue === item.correct;
      if (correct) score += 1;
      if (explanation) {
        explanation.className = `quiz-explanation ${correct ? 'ok' : 'bad'}`;
        explanation.textContent = item.explanation;
      }
    });

    setQuizBest(score);
    const alert = document.getElementById('quizAlert');
    showAlert(alert, `Результат: ${score} из 10.`, score >= 7 ? 'success' : 'error');
    const best = document.querySelector('.quiz-best strong');
    if (best) best.textContent = `${getQuizBest()}/10`;
    renderProfilePage();
  });
}

function initHeroSearch() {
  const search = document.getElementById('heroSearch');
  const button = document.getElementById('heroSearchBtn');
  if (!search || !button) return;
  const go = () => {
    const value = search.value.trim();
    window.location.href = `writers.html${value ? `?q=${encodeURIComponent(value)}` : ''}`;
  };
  button.addEventListener('click', go);
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter') go();
  });
}

function initHomeInterface() {
  const randomBtn = document.getElementById('openRandomWriterBtn');
  const scrollBtn = document.getElementById('scrollToPopularBtn');

  randomBtn?.addEventListener('click', () => {
    const writers = getAllWriters();
    if (!writers.length) return;
    const writer = writers[Math.floor(Math.random() * writers.length)];
    window.location.href = `writer.html?id=${encodeURIComponent(writer.id)}`;
  });

  scrollBtn?.addEventListener('click', () => {
    document.getElementById('featuredWriters')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function hydrateCatalogFromQuery() {
  const search = document.getElementById('searchInput');
  if (!search) return;
  const value = new URLSearchParams(window.location.search).get('q');
  if (value) search.value = value;
}

async function init() {
  await syncCloudData();
  ensureSeedData();
  applyTheme();
  const active = document.body.dataset.page || '';
  renderHeader(active);
  updateStats();
  hydrateCatalogFromQuery();
  renderFeaturedWriters();
  renderGallery();
  renderDailyWriter();
  renderEraBlocks();
  renderRecentBlock();
  renderWritersCatalog();
  renderWriterDetail();
  renderProfilePage();
  renderQuizPage();
  setupAuthForms();
  guardAdminPage();
  setupAdminPage();
  initHeroSearch();
  initHomeInterface();
  refreshFavoritesUI();
}

document.addEventListener('DOMContentLoaded', () => {
  init();
});





