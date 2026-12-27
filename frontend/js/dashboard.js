let dashboardDomains = [];
let activeTopicRequest = 0;
let activeDomainCard = null;
let lastOverviewData = null;
let activeEnergyMode = 'all';
let cachedDsaBank = null;
let cachedFundamentalsBank = null;

document.addEventListener('DOMContentLoaded', async () => {
    const user = getUser();
    if (user) {
        const account = document.getElementById('user-name');
        if (account) account.textContent = user.name;
        document.getElementById('hero-user-name').textContent = user.name;
        const level = document.getElementById('user-exp-badge');
        if (level) level.textContent = user.profile?.experience_level || 'fresher';
    }
    document.getElementById('domain-search')?.addEventListener('input', event => {
        const query = event.target.value.trim().toLowerCase();
        renderDomains(query
            ? dashboardDomains.filter(domain => `${domain.title} ${domain.description}`.toLowerCase().includes(query))
            : getFeaturedDomains(dashboardDomains));
    });
    document.getElementById('close-drawer-btn').addEventListener('click', () => {
        activeTopicRequest += 1;
        document.getElementById('topics-drawer').style.display = 'none';
        document.querySelectorAll('.domain-card').forEach(card => card.setAttribute('aria-expanded', 'false'));
        if (activeDomainCard?.isConnected) activeDomainCard.focus();
        else document.getElementById('domain-search').focus();
    });
    enhanceShortcutCards();
    initEnergyFilter();
    await Promise.allSettled([loadDashboardDomains(), loadDashboardStats(user), loadStudyOverview(), loadPrepPlanSummary()]);
});

function createShortcutIcon(kind) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const paths = {
        calendar: ['M8 2v4', 'M16 2v4', 'M3 10h18', 'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z'],
        code: ['m16 18 6-6-6-6', 'm8 6-6 6 6 6'],
        mic: ['M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v3'],
        file: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z', 'M14 2v6h6', 'M8 13h8', 'M8 17h5'],
        terminal: ['m4 17 6-6-6-6', 'M12 19h8'],
    };
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    (paths[kind] || paths.code).forEach(d => {
        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('d', d);
        svg.appendChild(path);
    });
    return svg;
}

function enhanceShortcutCards() {
    document.querySelectorAll('.career-shortcuts > a').forEach(card => {
        const indexEl = card.querySelector('.shortcut-index');
        const kind = card.getAttribute('data-icon');
        if (!indexEl || !kind || card.querySelector('.shortcut-head')) return;
        const head = document.createElement('div');
        head.className = 'shortcut-head';
        const iconWrap = document.createElement('span');
        iconWrap.className = 'shortcut-icon';
        iconWrap.setAttribute('aria-hidden', 'true');
        iconWrap.appendChild(createShortcutIcon(kind));
        indexEl.before(head);
        head.append(indexEl, iconWrap);
    });
}

async function loadPrepPlanSummary() {
    const el = document.getElementById('prep-plan-card-note');
    const slot = document.getElementById('prep-progress-slot');
    if (!el) return;
    try {
        const res = await authFetch('/prep-plan', { signal: AbortSignal.timeout(8000) });
        if (!res.ok) {
            await res.body?.cancel?.().catch(() => {});
            return;
        }
        const data = await res.json();
        const plan = data.plan;
        if (!plan) return;
        const s = plan.summary || {};
        const done = Number(s.completed_tasks) || 0;
        const total = Number(s.total_tasks) || 0;
        const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
        el.textContent = `${plan.target_role_label} · ${plan.days_remaining}d remaining`;
        if (slot) {
            const radius = 16;
            const circumference = 2 * Math.PI * radius;
            const offset = circumference * (1 - pct / 100);
            const svgNS = 'http://www.w3.org/2000/svg';
            const svg = document.createElementNS(svgNS, 'svg');
            svg.setAttribute('class', 'prep-ring-svg');
            svg.setAttribute('viewBox', '0 0 40 40');
            svg.setAttribute('aria-hidden', 'true');
            const track = document.createElementNS(svgNS, 'circle');
            track.setAttribute('class', 'prep-ring-track');
            track.setAttribute('cx', '20');
            track.setAttribute('cy', '20');
            track.setAttribute('r', String(radius));
            const fill = document.createElementNS(svgNS, 'circle');
            fill.setAttribute('class', 'prep-ring-fill');
            fill.setAttribute('cx', '20');
            fill.setAttribute('cy', '20');
            fill.setAttribute('r', String(radius));
            fill.setAttribute('stroke-dasharray', circumference.toFixed(2));
            fill.setAttribute('stroke-dashoffset', offset.toFixed(2));
            svg.append(track, fill);

            const meta = document.createElement('div');
            meta.className = 'prep-ring-meta';
            const topLine = document.createElement('b');
            topLine.textContent = `${pct}% complete`;
            const subLine = document.createElement('span');
            subLine.textContent = `${done}/${total} scheduled tasks done`;
            meta.append(topLine, subLine);

            slot.className = 'prep-progress-widget';
            slot.replaceChildren(svg, meta);
            slot.hidden = false;
        }
    } catch { }
}

function dashboardElement(tag, className, text) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text !== undefined) result.textContent = text;
    return result;
}

function normalizeProse(text) {
    return String(text || '').replace(/\s+--\s+/g, ' \u2014 ');
}

function getFeaturedDomains(domains) {
    if (!Array.isArray(domains) || domains.length <= 3) return domains || [];
    const activeSlugs = new Set();
    if (lastOverviewData) {
        [...(lastOverviewData.continue || []), ...(lastOverviewData.reviews || [])].forEach(item => {
            if (item?.domain_slug) activeSlugs.add(item.domain_slug);
            else if (item?.slug) activeSlugs.add(String(item.slug).split('-').slice(0, 2).join('-'));
        });
    }
    const ranked = domains.slice().sort((a, b) => {
        const aScore = activeSlugs.has(a.slug) ? 0 : 1;
        const bScore = activeSlugs.has(b.slug) ? 0 : 1;
        return aScore - bScore;
    });
    return ranked.slice(0, 3);
}

async function loadDashboardDomains() {
    const grid = document.getElementById('domain-grid');
    try {
        const response = await authFetch('/domains');
        if (!response.ok) throw new Error('unavailable');
        dashboardDomains = await response.json();
        const query = document.getElementById('domain-search')?.value?.trim().toLowerCase() || '';
        renderDomains(query
            ? dashboardDomains.filter(domain => `${domain.title} ${domain.description}`.toLowerCase().includes(query))
            : getFeaturedDomains(dashboardDomains));
    } catch {
        const notice = dashboardElement('div', 'workspace-empty', 'Learning paths could not be loaded. Your saved progress is unchanged. ');
        const retry = dashboardElement('button', 'btn-secondary', 'Retry');
        retry.type = 'button';
        retry.addEventListener('click', loadDashboardDomains);
        notice.appendChild(retry);
        grid.replaceChildren(notice);
    }
}

async function loadDashboardStats(user) {
    if (!user?.id) return;
    try {
        const responses = await Promise.all([authFetch(`/progress/${encodeURIComponent(user.id)}`), authFetch('/activity/streak')]);
        if (responses[0].ok) {
            const progress = await responses[0].json();
            document.getElementById('stats-completed').textContent = String(progress.filter(item => item.status === 'completed').length);
        } else document.getElementById('stats-completed').textContent = 'Unavailable';
        if (responses[1].ok) {
            const streak = await responses[1].json();
            const days = Number(streak.current_streak) || 0;
            document.getElementById('stats-streak').textContent = `${days} ${days === 1 ? 'day' : 'days'}`;
        } else document.getElementById('stats-streak').textContent = 'Unavailable';
    } catch {
        document.getElementById('stats-completed').textContent = 'Unavailable';
        document.getElementById('stats-streak').textContent = 'Unavailable';
    }
}

function studyLink(item, label, className = 'study-row') {
    const link = dashboardElement('a', className);
    link.href = `/topic/${encodeURIComponent(item.slug)}`;
    link.append(dashboardElement('strong', '', label || item.title), dashboardElement('span', '', item.reason || 'Open lesson'));
    return link;
}

function renderStudyMainFromOverview(data) {
    const main = document.getElementById('study-main');
    if (!main || !data) return;
    if (activeEnergyMode !== 'all') {
        renderEnergyMode(activeEnergyMode);
        return;
    }
    const next = data.continue[0] || data.reviews[0] || data.suggested;
    const isNew = data.has_history === false;
    main.replaceChildren(dashboardElement('p', 'workspace-eyebrow', data.continue.length ? 'Pick up where you left off' : data.reviews.length ? 'Recommended review' : isNew ? 'Your first study session' : 'Explore the curriculum'));
    main.append(dashboardElement('h2', '', next?.title || 'Choose a learning path'), dashboardElement('p', 'study-description', next?.reason || (isNew ? 'Start with a short lesson. Your queue will fill as you study and submit assessments.' : 'No pending reviews in your recent evidence. Explore another lesson or practice an interview.')));
    const action = dashboardElement('a', 'btn-primary', data.continue.length ? 'Continue lesson →' : data.reviews.length ? 'Review concept →' : isNew ? 'Start the first lesson →' : 'Browse lessons →');
    action.href = next && (data.continue.length || data.reviews.length || isNew) ? `/topic/${encodeURIComponent(next.slug)}` : '/learn';
    main.appendChild(action);
    if (data.continue.length > 1) {
        const more = dashboardElement('div', 'study-more');
        more.appendChild(dashboardElement('p', 'study-small-label', 'Also in progress'));
        data.continue.slice(1).forEach(item => more.appendChild(studyLink(item)));
        main.appendChild(more);
    }
}

async function renderEnergyMode(mode) {
    const main = document.getElementById('study-main');
    if (!main) return;
    if (mode === 'all') {
        if (lastOverviewData) renderStudyMainFromOverview(lastOverviewData);
        return;
    }
    if (mode === '5') {
        const review = lastOverviewData?.reviews?.[0];
        if (review) {
            main.replaceChildren(
                dashboardElement('p', 'workspace-eyebrow', '5 min · Quick win'),
                dashboardElement('h2', '', `Refresh: ${review.title}`),
                dashboardElement('p', 'study-description', `${review.reason || 'Answer 1 quick check to refresh your mastery evidence.'} Small reps beat skipping a day.`)
            );
            const cta = dashboardElement('a', 'btn-primary', 'Start 5-min check →');
            cta.href = `/topic/${encodeURIComponent(review.slug)}`;
            main.appendChild(cta);
            return;
        }
        if (!cachedFundamentalsBank) {
            try {
                const res = await authFetch('/fundamentals/cs', { signal: AbortSignal.timeout(6000) });
                if (res.ok) cachedFundamentalsBank = await res.json();
            } catch { }
        }
        const unanswered = (cachedFundamentalsBank?.questions || []).find(q => !q.previous_attempt);
        main.replaceChildren(
            dashboardElement('p', 'workspace-eyebrow', '5 min · Quick win'),
            dashboardElement('h2', '', unanswered ? `Quick Check: ${unanswered.topic}` : '2 CS Fundamentals MCQs'),
            dashboardElement('p', 'study-description', unanswered ? unanswered.question : 'Answer two fast OS, DBMS, Networking, or OOP checks right now without committing to a full session.')
        );
        const cta = dashboardElement('a', 'btn-primary', 'Open 5-min CS drill →');
        cta.href = unanswered ? `/fundamentals?subject=${encodeURIComponent(unanswered.subject)}` : '/fundamentals';
        main.appendChild(cta);
        return;
    }
    if (mode === '15') {
        if (!cachedDsaBank) {
            try {
                const res = await authFetch('/dsa/problems', { signal: AbortSignal.timeout(6000) });
                if (res.ok) cachedDsaBank = await res.json();
            } catch { }
        }
        const easyProblem = (cachedDsaBank?.problems || []).find(p => p.difficulty === 'easy' && !p.solved)
            || (cachedDsaBank?.problems || []).find(p => !p.solved);
        if (easyProblem) {
            main.replaceChildren(
                dashboardElement('p', 'workspace-eyebrow', '15 min · Focused sprint'),
                dashboardElement('h2', '', `DSA Sprint: ${easyProblem.title}`),
                dashboardElement('p', 'study-description', `${easyProblem.pattern} · ${(easyProblem.companies || []).slice(0, 2).join(', ')}. One problem, runnable Python/JS in browser.`)
            );
            const cta = dashboardElement('a', 'btn-primary', 'Solve in 15 min →');
            cta.href = `/dsa?slug=${encodeURIComponent(easyProblem.slug)}`;
            main.appendChild(cta);
            return;
        }
        main.replaceChildren(
            dashboardElement('p', 'workspace-eyebrow', '15 min · Focused sprint'),
            dashboardElement('h2', '', 'Practice 1 STAR Behavioral Prompt'),
            dashboardElement('p', 'study-description', 'Draft one concrete Situation–Task–Action–Result bullet set for your next HR/behavioral round.')
        );
        const cta = dashboardElement('a', 'btn-primary', 'Open HR bank →');
        cta.href = '/fundamentals?track=hr';
        main.appendChild(cta);
        return;
    }
    const deepTarget = lastOverviewData?.continue?.[0] || lastOverviewData?.suggested;
    main.replaceChildren(
        dashboardElement('p', 'workspace-eyebrow', '45 min · Deep work'),
        dashboardElement('h2', '', deepTarget?.title || 'Python Foundations Deep Session'),
        dashboardElement('p', 'study-description', deepTarget?.reason || 'Work through concept explanations, run the worked code examples, pass both checks, and submit the linked coding task.')
    );
    const cta = dashboardElement('a', 'btn-primary', 'Start 45-min session →');
    cta.href = deepTarget?.slug ? `/topic/${encodeURIComponent(deepTarget.slug)}` : '/learn';
    main.appendChild(cta);
}

function initEnergyFilter() {
    const bar = document.getElementById('study-energy-bar');
    if (!bar) return;
    bar.querySelectorAll('[data-energy]').forEach(btn => {
        btn.addEventListener('click', () => {
            activeEnergyMode = btn.getAttribute('data-energy') || 'all';
            bar.querySelectorAll('[data-energy]').forEach(item => {
                const active = item === btn;
                item.classList.toggle('is-active', active);
                item.setAttribute('aria-pressed', String(active));
            });
            renderEnergyMode(activeEnergyMode);
        });
    });
}

async function loadStudyOverview() {
    const overview = document.getElementById('study-overview');
    const main = document.getElementById('study-main');
    const reviews = document.getElementById('study-reviews');
    const note = document.getElementById('study-note');
    overview.setAttribute('aria-busy', 'true');
    note.textContent = '';
    try {
        const response = await authFetch('/workspace/overview', { signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error(response.headers.get('x-request-id') || '');
        const data = await response.json();
        if (!Array.isArray(data.continue) || !Array.isArray(data.reviews)) throw new Error('');
        lastOverviewData = data;
        if (dashboardDomains.length && !(document.getElementById('domain-search')?.value?.trim())) {
            renderDomains(getFeaturedDomains(dashboardDomains));
        }
        renderStudyMainFromOverview(data);
        reviews.replaceChildren();
        document.getElementById('review-count').textContent = String(data.counts.review);
        document.getElementById('stats-mastered').textContent = String(data.counts.mastered);
        if (!data.reviews.length) {
            reviews.append(
                dashboardElement('p', 'review-clear-title', 'Daily 3-minute refresher'),
                dashboardElement('p', 'study-description', 'Queue is clear right now. Keep recall sharp with 2 quick OS, DBMS, Networking, or OOP checks.')
            );
            const refresher = dashboardElement('a', 'btn-secondary', 'Start 3-min CS check →');
            refresher.href = '/fundamentals';
            refresher.style.marginTop = '8px';
            refresher.style.display = 'inline-flex';
            refresher.style.width = 'auto';
            refresher.style.textDecoration = 'none';
            const streakLine = document.getElementById('stats-streak')?.textContent;
            const summary = dashboardElement('p', 'study-footnote', streakLine && streakLine !== '—' ? `Current streak: ${streakLine}. Missed checks appear here automatically.` : 'Missed checks and stale mastery appear here automatically.');
            reviews.append(refresher, summary);
        } else data.reviews.forEach(item => reviews.appendChild(studyLink(item)));
        note.textContent = `${data.limited ? `Showing your ${data.window} most recently updated records per category. ` : ''}Mastery uses fresh assessment evidence, not reading time. Completed topics and mastery are different measures.`;
        document.getElementById('runner-note').textContent = data.capabilities.runner_configured ? 'Remote runner configured; availability checked when you run.' : 'Editor available. Remote execution is not configured yet.';
        if (!data.capabilities.ai_configured) note.textContent += ' AI tools are not configured on this instance.';
    } catch (error) {
        main.replaceChildren(dashboardElement('p', 'workspace-eyebrow', 'Study queue'), dashboardElement('h2', '', 'Your queue is temporarily unavailable.'), dashboardElement('p', 'study-description', 'Your saved work has not been changed. Retry, or browse lessons below.'));
        const retry = dashboardElement('button', 'btn-secondary', 'Retry study queue');
        retry.type = 'button';
        retry.addEventListener('click', loadStudyOverview);
        main.appendChild(retry);
        reviews.replaceChildren(dashboardElement('p', 'study-description', 'Assessment history could not be loaded. We won’t replace it with zeroes.'));
        document.getElementById('review-count').textContent = '—';
        document.getElementById('stats-mastered').textContent = '—';
        if (/^[a-f0-9]{32}$/.test(error.message)) note.textContent = `Support reference: ${error.message}`;
    } finally { overview.setAttribute('aria-busy', 'false'); }
}

function renderDomains(domains) {
    const grid = document.getElementById('domain-grid');
    grid.replaceChildren();
    if (!domains.length) {
        grid.appendChild(dashboardElement('p', 'workspace-empty', dashboardDomains.length ? 'No paths match your search. Try a different subject.' : 'No curriculum is available yet. Please check back later.'));
        return;
    }
    domains.forEach(domain => {
        const card = dashboardElement('button', 'domain-card glass-panel');
        card.type = 'button';
        card.setAttribute('aria-controls', 'topics-drawer');
        card.setAttribute('aria-expanded', 'false');
        card.append(dashboardElement('span', 'domain-card-kicker', 'Learning path'), dashboardElement('span', 'domain-name', domain.title), dashboardElement('span', 'domain-desc', normalizeProse(domain.description)));
        const footer = dashboardElement('span', 'domain-card-foot');
        const count = Array.isArray(domain.topics) ? domain.topics.length : 0;
        footer.append(dashboardElement('span', '', count ? `${count} ${count === 1 ? 'lesson' : 'lessons'}` : 'Explore the curriculum'), dashboardElement('strong', '', 'View path →'));
        card.appendChild(footer);
        card.addEventListener('click', () => {
            activeDomainCard = card;
            grid.querySelectorAll('.domain-card').forEach(item => item.setAttribute('aria-expanded', 'false'));
            card.setAttribute('aria-expanded', 'true');
            fetchAndShowTopics(domain);
        });
        grid.appendChild(card);
    });
}

async function fetchAndShowTopics(domain) {
    const request = ++activeTopicRequest;
    const drawer = document.getElementById('topics-drawer');
    const list = document.getElementById('topic-list');
    const title = document.getElementById('drawer-domain-title');
    title.textContent = domain.title;
    title.setAttribute('tabindex', '-1');
    drawer.style.display = 'block';
    list.replaceChildren(dashboardElement('p', 'workspace-empty', 'Loading lessons…'));
    drawer.scrollIntoView({ behavior: 'auto', block: 'start' });
    title.focus({ preventScroll: true });
    try {
        const response = await authFetch(`/domains/${encodeURIComponent(domain.slug)}/topics`);
        if (!response.ok) throw new Error('unavailable');
        const topics = await response.json();
        const progressMap = {};
        const user = getUser();
        if (user?.id) {
            try {
                const progressResponse = await authFetch(`/progress/${encodeURIComponent(user.id)}`);
                if (progressResponse.ok) (await progressResponse.json()).forEach(progress => { progressMap[progress.topic_slug] = progress.status; });
            } catch { }
        }
        if (request === activeTopicRequest) renderTopics(topics, progressMap);
    } catch {
        if (request !== activeTopicRequest) return;
        const notice = dashboardElement('div', 'workspace-empty', 'These lessons are temporarily unavailable. ');
        const retry = dashboardElement('button', 'btn-secondary', 'Retry');
        retry.type = 'button';
        retry.addEventListener('click', () => fetchAndShowTopics(domain));
        notice.appendChild(retry);
        list.replaceChildren(notice);
    }
}

function renderTopics(topics, progressMap) {
    const list = document.getElementById('topic-list');
    list.replaceChildren();
    if (!topics.length) { list.appendChild(dashboardElement('p', 'workspace-empty', 'This path has no published lessons yet.')); return; }
    topics.forEach(topic => {
        const status = progressMap[topic.slug] || 'not_started';
        const item = dashboardElement('a', 'topic-item');
        item.href = `/topic/${encodeURIComponent(topic.slug)}`;
        const information = dashboardElement('div', 'topic-info');
        information.appendChild(dashboardElement('span', 'topic-title', topic.title));
        const metadata = dashboardElement('div', 'topic-meta');
        const difficulty = ['beginner', 'intermediate', 'advanced'].includes(topic.difficulty) ? topic.difficulty : 'beginner';
        const statusClass = status === 'completed' ? 'status-completed' : status === 'in_progress' ? 'status-in-progress' : 'status-not-started';
        const label = status === 'completed' ? 'Completed' : status === 'in_progress' ? 'In progress' : 'Not started';
        metadata.append(dashboardElement('span', `problem-difficulty diff-${difficulty}`, difficulty), dashboardElement('span', `status-badge ${statusClass}`, label));
        information.appendChild(metadata);
        item.append(information, dashboardElement('span', 'domain-action', 'Study lesson →'));
        list.appendChild(item);
    });
}

