window.Paintopia = (() => {
  const CATEGORIES = [
    'Oil Painting',
    'Acrylic',
    'Watercolor',
    'Gouache',
    'Pastel',
    'Ink & Wash',
    'Mixed Media',
    'Abstract',
    'Landscape',
    'Portrait',
    'Still Life',
  ];

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDate(dateStr) {
    if (!dateStr) return 'N/A';
    const d = new Date(dateStr);
    if (Number.isNaN(d.getTime())) return String(dateStr);
    return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function showToast(message, duration = 3500) {
    const existing = document.querySelector('.toast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), duration);
  }

  async function api(url, options = {}) {
    const config = {
      credentials: 'same-origin',
      ...options,
    };
    if (config.body && !(config.body instanceof FormData) && typeof config.body === 'object') {
      config.headers = { 'Content-Type': 'application/json', ...(config.headers || {}) };
      config.body = JSON.stringify(config.body);
    }
    const res = await fetch(url, config);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  async function getCurrentUser() {
    try {
      const data = await api('/api/auth/me');
      return data.user;
    } catch {
      return null;
    }
  }

  function getDashboardUrl(role) {
    if (role === 'admin') return '/admin-dashboard.html';
    if (role === 'organiser') return '/organiser-dashboard.html';
    return '/artist-dashboard.html';
  }

  async function renderNavbar() {
    const header = document.getElementById('site-navbar');
    if (!header) return;

    const user = await getCurrentUser();
    window.currentUser = user;
    const path = window.location.pathname;

    const navItems = [
      { href: '/index.html', label: 'Home' },
      { href: '/discover-exhibitions.html', label: 'Discover Exhibitions' },
      { href: '/gallery.html', label: 'Public Gallery' },
      { href: '/artists.html', label: 'Artists' },
      { href: '/about.html', label: 'About' },
    ];

    if (user && user.role === 'artist') {
      navItems.push({ href: '/artist-dashboard.html', label: 'Artist Dashboard' });
      navItems.push({ href: '/upload-artwork.html', label: 'Upload Artwork' });
      navItems.push({
        href: '/my-applications.html',
        label: 'My Applications',
        badge: user.unread_notifications > 0 ? user.unread_notifications : 0,
      });
    } else if (user && user.role === 'organiser') {
      navItems.push({ href: '/organiser-dashboard.html', label: 'Organiser Dashboard' });
    } else if (user && user.role === 'admin') {
      navItems.push({ href: '/admin-dashboard.html', label: 'Admin Dashboard' });
    }

    const linksHtml = navItems
      .map((item) => {
        const active = path === item.href || (path === '/' && item.href === '/index.html') ? 'active' : '';
        const badgeHtml = item.badge ? `<span class="notif-badge">${item.badge}</span>` : '';
        return `<a href="${item.href}" class="${active}">${escapeHtml(item.label)}${badgeHtml}</a>`;
      })
      .join('');

    const actionsHtml = user
      ? `<span class="badge badge-sage">${escapeHtml(user.name)} (${escapeHtml(user.role)})</span>
         <button id="logout-btn" class="btn btn-outline btn-sm" type="button">Log Out</button>`
      : `<a href="/login.html" class="btn btn-outline btn-sm">Log In</a>
         <a href="/register.html" class="btn btn-primary btn-sm">Register</a>`;

    header.innerHTML = `
      <nav class="navbar">
        <div class="container navbar-inner">
          <a href="/index.html" class="brand">
            <span class="brand-mark">P</span>
            <span>Paintopia</span>
          </a>
          <button class="nav-toggle" type="button" aria-label="Toggle navigation">&#9776;</button>
          <div class="nav-links" id="nav-links">${linksHtml}</div>
          <div class="nav-actions">${actionsHtml}</div>
        </div>
      </nav>
    `;

    const toggleBtn = header.querySelector('.nav-toggle');
    const navLinks = header.querySelector('#nav-links');
    if (toggleBtn && navLinks) {
      toggleBtn.addEventListener('click', () => navLinks.classList.toggle('open'));
    }

    const logoutBtn = document.getElementById('logout-btn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        try {
          await api('/api/auth/logout', { method: 'POST' });
          window.location.href = '/login.html';
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    return user;
  }

  function renderFooter() {
    const footer = document.getElementById('site-footer');
    if (!footer) return;
    footer.innerHTML = `
      <footer class="footer">
        <div class="container footer-grid">
          <div>
            <h3 style="margin-bottom:0.5rem;">Paintopia</h3>
            <p>Connecting independent and emerging painters with real-world physical art exhibitions near them.</p>
          </div>
          <div>
            <h4>Explore</h4>
            <p><a href="/discover-exhibitions.html">Nearby Exhibitions</a></p>
            <p><a href="/gallery.html">Public Art Gallery</a></p>
            <p><a href="/artists.html">Emerging Artists</a></p>
          </div>
          <div>
            <h4>Platform</h4>
            <p><a href="/about.html">About Paintopia</a></p>
            <p><a href="/register.html">Join as Artist or Organiser</a></p>
            <p><a href="/login.html">Sign In</a></p>
          </div>
        </div>
      </footer>
    `;
  }

  function populateCategorySelect(selectEl, includeAll = true) {
    if (!selectEl) return;
    selectEl.innerHTML = includeAll ? '<option value="">All Categories</option>' : '';
    CATEGORIES.forEach((cat) => {
      const opt = document.createElement('option');
      opt.value = cat;
      opt.textContent = cat;
      selectEl.appendChild(opt);
    });
  }

  function statusBadgeClass(status) {
    switch (String(status).toLowerCase()) {
      case 'approved':
      case 'published':
      case 'verified':
        return 'badge-sage';
      case 'shortlisted':
      case 'pending':
      case 'pending_verification':
        return 'badge-ochre';
      case 'rejected':
        return 'badge-danger';
      default:
        return '';
    }
  }

  return {
    CATEGORIES,
    escapeHtml,
    formatDate,
    showToast,
    api,
    getCurrentUser,
    getDashboardUrl,
    renderNavbar,
    renderFooter,
    populateCategorySelect,
    statusBadgeClass,
  };
})();
