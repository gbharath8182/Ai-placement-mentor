document.addEventListener("DOMContentLoaded", async () => {
    hydrateUser();
    document.getElementById("download-readiness-pdf-btn")?.addEventListener("click", downloadReadinessPdf);
    const [overview, domainTime, solved, coverage, spokenProgress] = await Promise.all([
        fetchJson("/analytics/overview?period=0", {}),
        fetchJson("/analytics/domain-time?period=0", { series: [], data: [] }),
        fetchJson("/analytics/problems-solved?period=0", []),
        fetchJson("/analytics/skill-coverage", []),
        fetchJson("/mock-interview/spoken/progress", { delta: null })
    ]);
    renderCards(overview);
    renderDomainTime(domainTime);
    renderSolved(solved);
    renderCoverage(coverage);
    renderSpokenDelta(spokenProgress);
});

function renderSpokenDelta(progress) {
    const el = document.getElementById("spoken-delta-summary");
    if (!el || !progress?.delta) return;
    const d = progress.delta;
    const scorePart = d.latest_score_avg !== null && d.baseline_score_avg !== null
        ? ` Rubric avg: ${d.baseline_score_avg} → ${d.latest_score_avg}/10.`
        : "";
    el.textContent = `${d.headline}${scorePart} (${d.note})`;
}

function hydrateUser() {
    const user = getUser();
    if (!user) return;
    const nameEl = document.getElementById("user-name");
    if (nameEl) nameEl.textContent = user.name;
    const badge = document.getElementById("user-exp-badge");
    if (badge) {
        badge.textContent = user.profile.experience_level;
        badge.className = `experience-tag exp-${user.profile.experience_level}`;
    }
}

async function downloadReadinessPdf() {
    const btn = document.getElementById("download-readiness-pdf-btn");
    const status = document.getElementById("readiness-pdf-status");
    if (!btn) return;
    btn.disabled = true;
    if (status) status.textContent = "Generating evidence report...";
    try {
        const res = await authFetch("/analytics/readiness-report.pdf");
        if (!res.ok || !(res.headers.get("content-type") || "").includes("application/pdf")) {
            throw new Error("Could not generate readiness report right now.");
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "readiness-evidence-report.pdf";
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        if (status) status.textContent = "Evidence PDF downloaded (no synthetic scores).";
    } catch (err) {
        if (status) status.textContent = err.message || "PDF export failed.";
    } finally {
        btn.disabled = false;
    }
}

async function fetchJson(url, fallback) {
    try {
        const res = await authFetch(url);
        return res.ok ? await res.json() : fallback;
    } catch {
        return fallback;
    }
}

function chartTheme() {
    const styles = getComputedStyle(document.body || document.documentElement);
    const accent = styles.getPropertyValue("--accent-primary").trim() || "#69d9c8";
    const secondary = styles.getPropertyValue("--accent-secondary").trim() || "#e6a47d";
    const muted = styles.getPropertyValue("--text-muted").trim() || "#a9b7c6";
    const textMain = styles.getPropertyValue("--text-main").trim() || "#edf1f4";
    const border = styles.getPropertyValue("--border-color").trim() || "#304255";
    return { accent, secondary, muted, textMain, border };
}

function renderCards(data) {
    const cards = [
        ["Total Study", `${data.total_minutes || 0} min`],
        ["Active Domains", data.domains_active || 0],
        ["Topics Completed", data.problems_solved || 0],
        ["Consistency (30d)", `${data.consistency_pct || 0}%`]
    ];
    const container = document.getElementById("analytics-cards");
    container.replaceChildren(...cards.map(([label, value]) => {
        const box = document.createElement("div");
        box.className = "stat-box glass-panel";
        const info = document.createElement("div");
        info.className = "stat-info";
        const val = document.createElement("span");
        val.className = "stat-val";
        val.textContent = String(value);
        const lbl = document.createElement("span");
        lbl.className = "stat-lbl";
        lbl.textContent = label;
        info.append(val, lbl);
        box.appendChild(info);
        return box;
    }));
}

function renderDomainTime(payload) {
    const theme = chartTheme();
    const canvas = document.getElementById("domain-time-chart");
    const wrap = document.getElementById("domain-time-wrap");
    const emptyEl = document.getElementById("domain-time-empty");
    const metaEl = document.getElementById("domain-time-meta");
    if (!canvas) return;

    // Prefer backend-sorted totals; fall back to aggregating payload.data client-side
    let totals = Array.isArray(payload?.totals) && payload.totals.length
        ? payload.totals.filter(item => Number(item.minutes) > 0)
        : [];
    if (!totals.length && Array.isArray(payload?.series) && Array.isArray(payload?.data)) {
        const map = {};
        payload.series.forEach(name => {
            const sum = payload.data.reduce((acc, row) => acc + (Number(row[name]) || 0), 0);
            if (sum > 0) map[name] = Math.round(sum * 10) / 10;
        });
        totals = Object.entries(map)
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([domain, minutes]) => ({ domain, minutes }));
    }

    const periodLabel = payload?.period_label || "All time";
    if (!totals.length) {
        if (wrap) wrap.hidden = true;
        if (emptyEl) emptyEl.hidden = false;
        if (metaEl) metaEl.textContent = `${periodLabel} · 0 min logged`;
        return;
    }

    if (wrap) wrap.hidden = false;
    if (emptyEl) emptyEl.hidden = true;
    const totalMinutes = totals.reduce((acc, item) => acc + Number(item.minutes || 0), 0);
    if (metaEl) metaEl.textContent = `${periodLabel} · ${Math.round(totalMinutes)} min · ${totals.length} active`;

    const shown = totals.slice(0, 10);
    const dynamicHeight = Math.max(220, shown.length * 36 + 44);
    if (wrap) wrap.style.height = `${dynamicHeight}px`;

    const labels = shown.map(item => item.domain);
    const values = shown.map(item => item.minutes);
    const barColors = shown.map((_, i) => i === 0 ? theme.secondary : theme.accent);

    new Chart(canvas, {
        type: "bar",
        data: {
            labels,
            datasets: [{
                label: "Minutes",
                data: values,
                backgroundColor: barColors,
                borderRadius: 5,
                maxBarThickness: 22
            }]
        },
        options: {
            indexAxis: "y",
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        label: (ctx) => {
                            const mins = Number(ctx.raw || 0);
                            const pct = totalMinutes > 0 ? Math.round((mins / totalMinutes) * 100) : 0;
                            return ` ${mins} min (${pct}%)`;
                        }
                    }
                }
            },
            scales: {
                x: {
                    beginAtZero: true,
                    ticks: { color: theme.muted, callback: (v) => `${v}m` },
                    grid: { color: theme.border }
                },
                y: {
                    ticks: { color: theme.textMain, font: { size: 12 } },
                    grid: { display: false }
                }
            }
        }
    });
}

function withAlpha(color, alpha) {
    const hex = String(color || "").trim();
    const match = hex.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!match) return `rgba(105, 217, 200, ${alpha})`;
    const full = match[1].length === 3 ? match[1].split("").map(c => c + c).join("") : match[1];
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function renderSolved(rows) {
    const wrap = document.getElementById("solved-wrap");
    const emptyEl = document.getElementById("solved-empty");
    const canvas = document.getElementById("solved-chart");
    if (!Array.isArray(rows) || !rows.length) {
        if (wrap) wrap.hidden = true;
        if (emptyEl) emptyEl.hidden = false;
        return;
    }
    if (wrap) wrap.hidden = false;
    if (emptyEl) emptyEl.hidden = true;
    if (!canvas) return;
    const theme = chartTheme();
    new Chart(canvas, {
        type: "line",
        data: { labels: rows.map(row => row.date), datasets: [{ label: "Solved", data: rows.map(row => row.count), borderColor: theme.accent, backgroundColor: withAlpha(theme.accent, 0.14), fill: true, tension: .3, borderWidth: 2, pointRadius: 3 }] },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { ticks: { color: theme.muted }, grid: { color: theme.border } },
                y: { beginAtZero: true, ticks: { precision: 0, color: theme.muted }, grid: { color: theme.border } }
            }
        }
    });
}

function renderCoverage(rows) {
    const theme = chartTheme();
    new Chart(document.getElementById("coverage-chart"), {
        type: "radar",
        data: { labels: rows.map(row => row.domain), datasets: [{ label: "Coverage %", data: rows.map(row => row.coverage), borderColor: theme.secondary, backgroundColor: withAlpha(theme.secondary, 0.16), borderWidth: 2 }] },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: { r: { suggestedMin: 0, suggestedMax: 100, ticks: { color: theme.muted, backdropColor: "transparent" }, grid: { color: theme.border }, angleLines: { color: theme.border }, pointLabels: { color: theme.textMain } } }
        }
    });
}
