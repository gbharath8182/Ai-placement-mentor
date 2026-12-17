document.addEventListener("DOMContentLoaded", async () => {
    hydrateUser();
    document.getElementById("download-readiness-pdf-btn")?.addEventListener("click", downloadReadinessPdf);
    const [overview, domainTime, solved, coverage, spokenProgress] = await Promise.all([
        fetchJson("/analytics/overview", {}),
        fetchJson("/analytics/domain-time?period=30", { series: [], data: [] }),
        fetchJson("/analytics/problems-solved?period=30", []),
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
        ["Consistency", `${data.consistency_pct || 0}%`]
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
    const labels = payload.data.map(row => row.date);
    const colors = [theme.accent, theme.secondary, "#7b949f", "#809276", "#9fab93", "#536f49"];
    new Chart(document.getElementById("domain-time-chart"), {
        type: "bar",
        data: { labels, datasets: payload.series.map((name, i) => ({ label: name, data: payload.data.map(row => row[name] || 0), backgroundColor: colors[i % colors.length] })) },
        options: {
            responsive: true,
            plugins: { legend: { labels: { color: theme.textMain } } },
            scales: {
                x: { stacked: true, ticks: { color: theme.muted }, grid: { color: theme.border } },
                y: { stacked: true, beginAtZero: true, ticks: { color: theme.muted }, grid: { color: theme.border } }
            }
        }
    });
}

function renderSolved(rows) {
    const theme = chartTheme();
    new Chart(document.getElementById("solved-chart"), {
        type: "line",
        data: { labels: rows.map(row => row.date), datasets: [{ label: "Solved", data: rows.map(row => row.count), borderColor: theme.accent, backgroundColor: "rgba(105, 217, 200, .12)", fill: true, tension: .3 }] },
        options: {
            responsive: true,
            plugins: { legend: { labels: { color: theme.textMain } } },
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
        data: { labels: rows.map(row => row.domain), datasets: [{ label: "Coverage %", data: rows.map(row => row.coverage), borderColor: theme.secondary, backgroundColor: "rgba(230, 164, 125, .14)" }] },
        options: {
            responsive: true,
            plugins: { legend: { labels: { color: theme.textMain } } },
            scales: { r: { suggestedMin: 0, suggestedMax: 100, ticks: { color: theme.muted, backdropColor: "transparent" }, grid: { color: theme.border }, angleLines: { color: theme.border }, pointLabels: { color: theme.textMain } } }
        }
    });
}
