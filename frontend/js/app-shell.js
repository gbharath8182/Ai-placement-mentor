(function () {
    const groups = [
        ['Workspace', [['Dashboard', '/dashboard'], ['AI Mentor', '/mentor'], ['Learning paths', '/roadmap'], ['Analytics', '/analytics']]],
        ['Study', [['Curriculum', '/learn'], ['DSA Track', '/dsa'], ['CS Fundamentals', '/fundamentals'], ['Code workspace', '/playground'], ['Reference library', '/cheatsheets'], ['Aptitude practice', '/aptitude']]],
        ['Career', [['Mock interviews', '/mock-interview'], ['Resume studio', '/resume']]],
    ];
    const path = window.location.pathname;
    function readUser() {
        try { return typeof getUser === 'function' ? getUser() : JSON.parse(localStorage.getItem('user') || 'null'); }
        catch { return null; }
    }
    const user = readUser();

    function element(tag, className, text) {
        const result = document.createElement(tag);
        if (className) result.className = className;
        if (text !== undefined) result.textContent = text;
        return result;
    }

    function brand(destination) {
        const link = element('a', 'workspace-brand');
        link.href = destination;
        link.append(element('span', 'workspace-monogram', 'AM'), element('span', 'workspace-brand-name', 'AI Placement Mentor'));
        return link;
    }

    function authLayout() {
        const card = document.querySelector('.auth-card');
        if (!card) return;
        document.body.classList.add('auth-premium');
        const layout = element('main', 'auth-layout');
        const story = element('section', 'auth-story');
        story.setAttribute('aria-label', 'Interview warm-up');

        const warmup = element('div', 'auth-warmup');
        const topRow = element('div', 'auth-warmup-head');
        const tag = element('span', 'auth-warmup-tag', 'WARM-UP · PYTHON');
        const counter = element('span', 'auth-warmup-count', '1 / 4');
        topRow.append(tag, counter);

        const prompt = element('p', 'auth-warmup-q', '');
        const optionsBox = element('div', 'auth-warmup-opts');
        const feedback = element('p', 'auth-warmup-fb', '');
        feedback.hidden = true;
        const nextBtn = element('button', 'auth-warmup-next', 'Next warm-up →');
        nextBtn.type = 'button';

        const bank = [
            {
                tag: 'WARM-UP · PYTHON',
                q: 'What does len({1, True, 1.0}) evaluate to in Python?',
                opts: ['1', '2', '3', 'TypeError'],
                ans: 0,
                why: '1 == True == 1.0 and all three share the same hash, so a set keeps only one entry.'
            },
            {
                tag: 'WARM-UP · DSA',
                q: 'Which structure gives O(1) push/pop at both ends?',
                opts: ['list', 'deque', 'heapq', 'bisect'],
                ans: 1,
                why: 'collections.deque uses a doubly-linked block list; list.insert(0, x) is O(n).'
            },
            {
                tag: 'WARM-UP · SQL',
                q: 'Where must a LEFT JOIN filter on the right table go to keep unmatched left rows?',
                opts: ['In WHERE', 'In ON', 'In HAVING', 'In GROUP BY'],
                ans: 1,
                why: 'Filtering the right table in WHERE removes NULL rows and turns it into an INNER JOIN.'
            },
            {
                tag: 'WARM-UP · SYSTEMS',
                q: 'Roughly how many average QPS is 1,000,000 requests per day?',
                opts: ['~1.2 QPS', '~12 QPS', '~120 QPS', '~1,200 QPS'],
                ans: 1,
                why: '86,400 seconds/day → 1M / 86,400 ≈ 11.6 QPS average (plan 2–5× for peak).'
            },
        ];

        let idx = 0;
        function renderWarmup() {
            const item = bank[idx % bank.length];
            tag.textContent = item.tag;
            counter.textContent = `${(idx % bank.length) + 1} / ${bank.length}`;
            prompt.textContent = item.q;
            feedback.hidden = true;
            feedback.textContent = '';
            feedback.className = 'auth-warmup-fb';
            optionsBox.replaceChildren();
            item.opts.forEach((label, i) => {
                const btn = element('button', 'auth-warmup-opt', label);
                btn.type = 'button';
                btn.addEventListener('click', () => {
                    optionsBox.querySelectorAll('button').forEach((b, bi) => {
                        b.disabled = true;
                        if (bi === item.ans) b.classList.add('is-right');
                        else if (bi === i) b.classList.add('is-wrong');
                    });
                    feedback.textContent = (i === item.ans ? 'Exact — ' : 'Not quite — ') + item.why;
                    feedback.classList.add(i === item.ans ? 'is-right' : 'is-wrong');
                    feedback.hidden = false;
                });
                optionsBox.appendChild(btn);
            });
        }
        nextBtn.addEventListener('click', () => { idx = (idx + 1) % bank.length; renderWarmup(); });
        renderWarmup();

        const copy = element('div', 'auth-story-copy');
        copy.append(
            element('h1', '', 'Think on your feet before you even sign in.'),
            element('p', '', 'No fluff. Code checks, hands-free voice mocks, and verified PDFs waiting on the other side.')
        );
        warmup.append(topRow, prompt, optionsBox, feedback, nextBtn);
        story.append(brand('/'), copy, warmup);
        card.before(layout);
        layout.append(story, card);
        card.id = card.id || 'main-content';
        const oldBrand = card.querySelector('.auth-brand-row .nav-brand');
        if (oldBrand) oldBrand.replaceWith(brand('/'));
        card.querySelector('.logo-icon')?.remove();
    }

    function workspace() {
        const previous = document.querySelector('.app-fallback-nav') || (path === '/learn' && user ? document.querySelector('.dashboard-nav') : null);
        if (!previous) return;
        document.body.classList.add('app-page');
        const sidebar = element('aside', 'workspace-sidebar');
        sidebar.id = 'workspace-sidebar';
        sidebar.setAttribute('aria-label', 'Workspace navigation');
        const close = element('button', 'workspace-close', 'Close navigation');
        close.type = 'button';
        sidebar.append(brand('/dashboard'), close);
        const navigation = element('nav', 'workspace-navigation');
        navigation.setAttribute('aria-label', 'Primary');
        let currentLabel = path.startsWith('/topic/') ? 'Lesson' : 'Workspace';
        groups.forEach(([heading, entries]) => {
            const section = element('div', 'workspace-nav-group');
            section.appendChild(element('p', 'workspace-nav-label', heading));
            entries.forEach(([label, href]) => {
                const link = element('a', 'workspace-nav-link', label);
                link.href = href;
                if (path === href || (href === '/learn' && path.startsWith('/topic/'))) {
                    link.setAttribute('aria-current', 'page');
                    if (!path.startsWith('/topic/')) currentLabel = label;
                }
                section.appendChild(link);
            });
            navigation.appendChild(section);
        });
        const footer = element('div', 'workspace-account');
        const profile = element('a', 'workspace-profile');
        profile.href = user ? '/profile' : '/login';
        const name = element('span', '', user?.name || 'Guest reader');
        name.id = 'user-name';
        const level = element('span', 'experience-tag', user?.profile?.experience_level || 'Public curriculum');
        level.id = 'user-exp-badge';
        profile.append(name, level);
        if (path === '/profile') { profile.setAttribute('aria-current', 'page'); currentLabel = 'Profile'; }
        const theme = element('button', 'workspace-appearance theme-toggle', 'Appearance');
        theme.id = 'theme-toggle';
        theme.type = 'button';
        footer.append(profile, theme);
        if (user) {
            const reportBtn = element('button', 'workspace-signout', 'Report a problem');
            reportBtn.type = 'button';
            reportBtn.id = 'workspace-report-btn';
            reportBtn.addEventListener('click', () => window.workspaceReportProblem?.());
            const logout = element('button', 'workspace-signout', 'Sign out');
            logout.type = 'button';
            logout.addEventListener('click', () => logoutUser());
            footer.append(reportBtn, logout);
        } else {
            const login = element('a', 'workspace-signout', 'Sign in');
            login.href = '/login';
            footer.appendChild(login);
        }
        sidebar.append(navigation, footer);
        previous.replaceWith(sidebar);
        const main = document.querySelector('main') || document.querySelector('.cs-container');
        if (!main) return;
        if (main.tagName !== 'MAIN') main.setAttribute('role', 'main');
        main.id = main.id || 'main-content';
        if (!document.querySelector('.skip-link')) {
            const skip = element('a', 'skip-link', 'Skip to content');
            skip.href = '#' + main.id;
            document.body.prepend(skip);
        }
        const topbar = element('header', 'workspace-topbar');
        const menu = element('button', 'workspace-menu', 'Menu');
        menu.type = 'button';
        menu.setAttribute('aria-controls', sidebar.id);
        menu.setAttribute('aria-expanded', 'false');
        const breadcrumb = element('p', 'workspace-breadcrumb');
        breadcrumb.append(element('span', '', 'Workspace'), element('span', 'workspace-divider', '/'), element('strong', '', currentLabel));
        const home = element('a', 'workspace-home-link', 'Visit homepage');
        home.href = '/';
        const search = element('button', 'workspace-search-trigger', 'Search');
        search.type = 'button';
        search.setAttribute('aria-haspopup', 'dialog');
        search.setAttribute('aria-label', 'Search tools and lessons');
        search.appendChild(element('kbd', '', 'Ctrl K'));
        topbar.append(menu, breadcrumb, search, home);
        main.before(topbar);
        const connection = element('p', 'workspace-connection', 'You appear to be offline. Reconnect before submitting work; unsent edits are not backed up.');
        connection.setAttribute('role', 'status');
        connection.hidden = navigator.onLine !== false;
        topbar.after(connection);
        window.addEventListener('offline', () => { connection.hidden = false; });
        window.addEventListener('online', () => { connection.hidden = true; });
        const searchScript = document.createElement('script');
        searchScript.src = '/static/js/workspace-search.js';
        searchScript.addEventListener('error', () => { search.textContent = 'Browse curriculum'; search.addEventListener('click', () => { window.location.href = '/learn'; }); });
        document.body.appendChild(searchScript);
        const backdrop = element('button', 'workspace-backdrop');
        backdrop.type = 'button';
        backdrop.setAttribute('aria-label', 'Close navigation');
        backdrop.hidden = true;
        document.body.appendChild(backdrop);
        const mobile = window.matchMedia('(max-width: 960px)');
        let open = false;

        function update(focus = false) {
            const visible = !mobile.matches || open;
            sidebar.inert = !visible;
            sidebar.setAttribute('aria-hidden', String(!visible));
            document.body.classList.toggle('workspace-nav-open', mobile.matches && open);
            menu.setAttribute('aria-expanded', String(mobile.matches && open));
            backdrop.hidden = !mobile.matches || !open;
            if (focus) (open ? close : menu).focus();
        }

        menu.addEventListener('click', () => { open = !open; update(true); });
        [close, backdrop].forEach(button => button.addEventListener('click', () => { open = false; update(true); }));
        document.addEventListener('keydown', event => {
            if (!mobile.matches || !open) return;
            if (event.key === 'Escape') { open = false; update(true); }
            if (event.key === 'Tab') {
                const focusable = [...sidebar.querySelectorAll('a, button')].filter(item => !item.hidden && !item.disabled);
                const first = focusable[0];
                const last = focusable.at(-1);
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }
        });
        mobile.addEventListener('change', () => { open = false; update(); });
        update();
        function updateCharts() {
            if (!window.Chart) return;
            const styles = getComputedStyle(document.body);
            const color = styles.getPropertyValue('--text-muted').trim();
            const textMain = styles.getPropertyValue('--text-main').trim() || color;
            const border = styles.getPropertyValue('--border-color').trim();
            Chart.defaults.color = color;
            Chart.defaults.borderColor = border;
            Chart.defaults.font.family = styles.getPropertyValue('--font-sans').trim();
            Object.values(Chart.instances).forEach(chart => {
                if (chart.options.plugins?.legend?.labels) {
                    chart.options.plugins.legend.labels.color = textMain;
                }
                Object.values(chart.options.scales || {}).forEach(scale => {
                    if (scale.ticks) {
                        scale.ticks.color = color;
                        if ('backdropColor' in scale.ticks || chart.config?.type === 'radar') {
                            scale.ticks.backdropColor = 'transparent';
                        }
                    }
                    if (scale.grid) scale.grid.color = border;
                    if (scale.angleLines) scale.angleLines.color = border;
                    if (scale.pointLabels) scale.pointLabels.color = textMain;
                });
                chart.update('none');
            });
        }
        updateCharts();
        window.addEventListener('appearancechange', updateCharts);
    }

    window.workspaceConfirm = function ({ title = 'Confirm action', message = '', confirmLabel = 'Confirm', cancelLabel = 'Cancel' } = {}) {
        return new Promise(resolve => {
            if (typeof HTMLDialogElement === 'undefined' || typeof document.createElement('dialog').showModal !== 'function') {
                resolve(true);
                return;
            }
            const returnFocus = document.activeElement;
            const dialog = element('dialog', 'workspace-command workspace-confirm-dialog');
            dialog.setAttribute('aria-labelledby', 'workspace-confirm-title');
            const heading = element('h2', '', title);
            heading.id = 'workspace-confirm-title';
            const body = element('p', '', message);
            const actions = element('div', 'workspace-confirm-actions');
            const cancelBtn = element('button', 'btn-secondary', cancelLabel);
            cancelBtn.type = 'button';
            const confirmBtn = element('button', 'btn-primary', confirmLabel);
            confirmBtn.type = 'button';
            let settled = false;
            function finish(value) {
                if (settled) return;
                settled = true;
                if (dialog.open) dialog.close();
                dialog.remove();
                if (returnFocus?.isConnected) returnFocus.focus();
                resolve(value);
            }
            cancelBtn.addEventListener('click', () => finish(false));
            confirmBtn.addEventListener('click', () => finish(true));
            dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
            dialog.addEventListener('click', event => { if (event.target === dialog) finish(false); });
            actions.append(cancelBtn, confirmBtn);
            dialog.append(heading, body, actions);
            document.body.appendChild(dialog);
            dialog.showModal();
            confirmBtn.focus();
        });
    };

    window.workspaceReportProblem = function () {
        if (typeof HTMLDialogElement === 'undefined' || typeof document.createElement('dialog').showModal !== 'function') {
            return;
        }
        const returnFocus = document.activeElement;
        const dialog = element('dialog', 'workspace-command workspace-confirm-dialog');
        dialog.setAttribute('aria-labelledby', 'workspace-report-title');
        const heading = element('h2', '', 'Report a problem');
        heading.id = 'workspace-report-title';
        const intro = element('p', 'muted-text', 'Describe a bug, wrong answer key, or layout glitch. No private analytics or passwords are attached.');

        const catSelect = element('select', 'form-select');
        catSelect.setAttribute('aria-label', 'Issue category');
        [['bug', 'Bug or error'], ['content', 'Wrong answer / content'], ['ui', 'Mobile / layout issue'], ['feature', 'Feature suggestion']].forEach(([val, lbl]) => {
            const opt = element('option', '', lbl);
            opt.value = val;
            catSelect.appendChild(opt);
        });

        const msgBox = element('textarea', 'form-input');
        msgBox.rows = 4;
        msgBox.maxLength = 1500;
        msgBox.placeholder = 'What happened and what did you expect to happen?';
        msgBox.style.width = '100%';
        msgBox.style.marginTop = '10px';

        const status = element('p', 'muted-text', '');
        status.style.fontSize = '0.84rem';
        status.style.marginTop = '8px';

        const actions = element('div', 'workspace-confirm-actions');
        const cancelBtn = element('button', 'btn-secondary', 'Close');
        cancelBtn.type = 'button';
        const submitBtn = element('button', 'btn-primary', 'Send report');
        submitBtn.type = 'button';

        function closeDialog() {
            if (dialog.open) dialog.close();
            dialog.remove();
            if (returnFocus?.isConnected) returnFocus.focus();
        }
        cancelBtn.addEventListener('click', closeDialog);
        dialog.addEventListener('cancel', (event) => { event.preventDefault(); closeDialog(); });
        submitBtn.addEventListener('click', async () => {
            const msg = msgBox.value.trim();
            if (msg.length < 5) {
                status.textContent = 'Please add at least 5 characters so we can reproduce the issue.';
                return;
            }
            submitBtn.disabled = true;
            status.textContent = 'Sending...';
            try {
                const res = await authFetch('/feedback', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ category: catSelect.value, page: window.location.pathname || '/', message: msg }),
                });
                if (!res.ok) throw new Error('Could not send report right now.');
                status.textContent = 'Thank you — report logged for review.';
                msgBox.value = '';
                submitBtn.hidden = true;
            } catch (err) {
                status.textContent = err.message || 'Could not send report.';
                submitBtn.disabled = false;
            }
        });

        actions.append(cancelBtn, submitBtn);
        dialog.append(heading, intro, catSelect, msgBox, status, actions);
        document.body.appendChild(dialog);
        dialog.showModal();
        msgBox.focus();
    };

    if (document.body.classList.contains('auth-container')) authLayout();
    else workspace();

    if (document.head && !document.querySelector('link[rel="manifest"]')) {
        const manifest = document.createElement('link');
        manifest.rel = 'manifest';
        manifest.href = '/manifest.webmanifest';
        document.head.appendChild(manifest);
    }
    if (typeof navigator !== 'undefined' && navigator.onLine !== false && document.head && !document.getElementById('google-fonts-css')) {
        window.addEventListener('load', () => {
            if (navigator.onLine === false || document.getElementById('google-fonts-css')) return;
            const fonts = document.createElement('link');
            fonts.id = 'google-fonts-css';
            fonts.rel = 'stylesheet';
            fonts.href = 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap';
            document.head.appendChild(fonts);
        });
    }
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && (window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
        window.addEventListener('load', () => {
            const hadController = Boolean(navigator.serviceWorker.controller);
            let refreshed = false;
            navigator.serviceWorker.addEventListener('controllerchange', () => {
                if (hadController && !refreshed) {
                    refreshed = true;
                    window.location.reload();
                }
            });
            navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
                .then((registration) => registration.update().catch(() => null))
                .catch(() => null);
        });
    }
})();
