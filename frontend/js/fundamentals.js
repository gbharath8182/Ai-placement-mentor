let activeTrack = "cs";
let cachedCsPayload = null;
let cachedHrPayload = null;

function fEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
}

function showFundBanner(message, isError = true) {
    const banner = document.getElementById("fund-banner");
    if (!banner) return;
    banner.textContent = message || "";
    banner.className = `ui-status-banner ${isError ? "is-error" : "is-success"}`;
    banner.hidden = !message;
}

function updateSummaryStrip() {
    if (cachedCsPayload?.stats) {
        const s = cachedCsPayload.stats;
        document.getElementById("fund-stat-answered").textContent = `${s.total_answered ?? 0} / ${s.total_questions ?? 0}`;
        document.getElementById("fund-stat-accuracy").textContent = s.accuracy_pct === null || s.accuracy_pct === undefined ? "—" : `${s.accuracy_pct}%`;
    }
    if (cachedHrPayload) {
        document.getElementById("fund-stat-hr-practiced").textContent = `${cachedHrPayload.practiced_count ?? 0} / ${cachedHrPayload.total ?? 0}`;
    }
}

function setActiveTab(track) {
    activeTrack = track;
    showFundBanner("");
    document.getElementById("fund-tab-cs")?.classList.toggle("active", track === "cs");
    document.getElementById("fund-tab-hr")?.classList.toggle("active", track === "hr");

    const csFilter = document.getElementById("fund-subject-filter");
    const hrFilter = document.getElementById("fund-hr-filter");
    const notesStrip = document.getElementById("fund-notes-strip");
    if (csFilter) csFilter.hidden = track !== "cs";
    if (hrFilter) hrFilter.hidden = track !== "hr";
    if (notesStrip) notesStrip.hidden = track !== "cs";

    if (track === "cs") loadCSFundamentals();
    else loadHRQuestions();
}

function renderSubjectNotes(subjects, selectedSlug) {
    const strip = document.getElementById("fund-notes-strip");
    if (!strip) return;
    strip.innerHTML = "";
    const list = selectedSlug === "all" ? subjects : subjects.filter((s) => s.slug === selectedSlug);
    list.forEach((subj) => {
        const card = fEl("article", "glass-panel");
        card.style.padding = "18px 20px";
        const heading = fEl("h2", null, subj.title);
        heading.style.fontSize = "1.02rem";
        heading.style.marginBottom = "6px";
        const summary = fEl("p", "muted-text", subj.summary);
        summary.style.fontSize = "0.86rem";
        summary.style.marginBottom = "10px";
        const ul = fEl("ul");
        ul.style.paddingLeft = "18px";
        ul.style.margin = "0";
        ul.style.fontSize = "0.84rem";
        ul.style.lineHeight = "1.55";
        subj.key_notes.forEach((note) => ul.appendChild(fEl("li", null, note)));
        card.append(heading, summary, ul);
        strip.appendChild(card);
    });
}

function renderCSQuestions(questions, subjects) {
    const host = document.getElementById("fund-content");
    if (!host) return;
    host.innerHTML = "";
    const subjectTitleMap = Object.fromEntries((subjects || []).map((s) => [s.slug, s.title]));

    if (!questions.length) {
        host.appendChild(fEl("p", "muted-text", "No CS questions match the selected filter."));
        return;
    }

    questions.forEach((q, idx) => {
        const card = fEl("article", "aptitude-card glass-panel");
        card.style.marginBottom = "16px";
        card.style.padding = "20px";

        const meta = fEl("div", "aptitude-card-meta");
        meta.style.display = "flex";
        meta.style.flexWrap = "wrap";
        meta.style.gap = "8px";
        meta.style.marginBottom = "10px";
        meta.append(
            fEl("span", "pill", subjectTitleMap[q.subject] || q.subject.toUpperCase()),
            fEl("span", "pill", q.topic),
            fEl("span", "pill", q.difficulty)
        );

        const prompt = fEl("h3", null, `${idx + 1}. ${q.question}`);
        prompt.style.fontSize = "1rem";
        prompt.style.lineHeight = "1.5";
        prompt.style.marginBottom = "14px";

        const optionsWrap = fEl("div");
        optionsWrap.style.display = "grid";
        optionsWrap.style.gap = "8px";

        const feedbackBox = fEl("div");
        feedbackBox.style.marginTop = "12px";
        feedbackBox.style.fontSize = "0.88rem";
        if (q.previous_attempt) {
            feedbackBox.textContent = q.previous_attempt.correct
                ? `Last saved answer (${q.previous_attempt.selected_option}): Correct`
                : `Last saved answer (${q.previous_attempt.selected_option}): Incorrect — select an option to re-check.`;
            feedbackBox.style.color = q.previous_attempt.correct ? "var(--success-text, #4ade80)" : "var(--text-muted)";
        }

        Object.entries(q.options || {}).forEach(([letter, text]) => {
            const btn = fEl("button", "btn-secondary", `${letter}. ${text}`);
            btn.type = "button";
            btn.style.textAlign = "left";
            btn.style.justifyContent = "flex-start";
            btn.style.padding = "10px 14px";
            btn.style.whiteSpace = "normal";
            if (q.previous_attempt?.selected_option === letter) {
                btn.style.borderColor = "var(--accent-primary)";
            }

            btn.addEventListener("click", async () => {
                btn.disabled = true;
                try {
                    const res = await authFetch("/fundamentals/cs/check", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ question_id: q.id, selected_option: letter }),
                    });
                    const data = await res.json();
                    if (!res.ok) throw new Error(data.detail || "Check failed");
                    if (cachedCsPayload) cachedCsPayload.stats = data.stats;
                    updateSummaryStrip();
                    feedbackBox.textContent = data.correct
                        ? `Correct (${data.correct_option}): ${data.explanation}`
                        : `Incorrect — correct option is ${data.correct_option}. ${data.explanation}`;
                    feedbackBox.style.color = data.correct ? "var(--success-text, #4ade80)" : "#f87171";
                } catch (err) {
                    showFundBanner(err.message || "Could not verify answer right now.");
                } finally {
                    btn.disabled = false;
                }
            });
            optionsWrap.appendChild(btn);
        });

        card.append(meta, prompt, optionsWrap, feedbackBox);
        host.appendChild(card);
    });
}

function renderHRQuestions(questions) {
    const host = document.getElementById("fund-content");
    if (!host) return;
    host.innerHTML = "";

    if (!questions.length) {
        host.appendChild(fEl("p", "muted-text", "No HR questions match this category."));
        return;
    }

    questions.forEach((q, idx) => {
        const card = fEl("article", "aptitude-card glass-panel");
        card.style.marginBottom = "18px";
        card.style.padding = "22px";

        const badge = fEl("span", "pill", q.category);
        const prompt = fEl("h3", null, `${idx + 1}. ${q.question}`);
        prompt.style.margin = "10px 0 12px";
        prompt.style.fontSize = "1.02rem";
        prompt.style.lineHeight = "1.5";

        const lookTitle = fEl("strong", null, "What interviewers look for:");
        lookTitle.style.display = "block";
        lookTitle.style.fontSize = "0.85rem";
        const lookList = fEl("ul");
        lookList.style.margin = "6px 0 12px";
        lookList.style.paddingLeft = "18px";
        lookList.style.fontSize = "0.86rem";
        q.what_interviewers_look_for.forEach((pt) => lookList.appendChild(fEl("li", null, pt)));

        const starWrap = fEl("div");
        starWrap.style.display = "grid";
        starWrap.style.gap = "4px";
        starWrap.style.fontSize = "0.84rem";
        starWrap.style.marginBottom = "12px";
        starWrap.append(
            fEl("div", "muted-text", `Situation: ${q.star_prompts.situation}`),
            fEl("div", "muted-text", `Task: ${q.star_prompts.task}`),
            fEl("div", "muted-text", `Action: ${q.star_prompts.action}`),
            fEl("div", "muted-text", `Result: ${q.star_prompts.result}`)
        );

        const label = fEl("label", "muted-text", "Your personal project-grounded STAR outline:");
        label.htmlFor = `hr-note-${q.id}`;
        label.style.display = "block";
        label.style.fontSize = "0.82rem";
        label.style.marginBottom = "6px";

        const textarea = fEl("textarea", "form-input");
        textarea.id = `hr-note-${q.id}`;
        textarea.rows = 3;
        textarea.maxLength = 1500;
        textarea.value = q.saved_note || "";
        textarea.placeholder = "Jot concrete project metrics, constraints, and what YOU built...";
        textarea.style.width = "100%";
        textarea.style.marginBottom = "10px";

        const actions = fEl("div");
        actions.style.display = "flex";
        actions.style.alignItems = "center";
        actions.style.gap = "10px";
        const saveBtn = fEl("button", "btn-primary", "Save STAR Note");
        saveBtn.type = "button";
        saveBtn.style.width = "auto";
        saveBtn.style.padding = "7px 14px";
        const status = fEl("span", "muted-text", q.saved_note ? "Saved to your workspace" : "");
        status.style.fontSize = "0.82rem";

        saveBtn.addEventListener("click", async () => {
            saveBtn.disabled = true;
            status.textContent = "Saving...";
            try {
                const res = await authFetch("/fundamentals/hr/note", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ question_id: q.id, note: textarea.value }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.detail || "Save failed");
                q.saved_note = data.note || "";
                status.textContent = data.saved ? "Saved!" : "Cleared";
                if (cachedHrPayload?.questions) {
                    cachedHrPayload.practiced_count = cachedHrPayload.questions.filter((item) => (item.saved_note || "").trim()).length;
                    updateSummaryStrip();
                }
            } catch (err) {
                status.textContent = err.message || "Error saving note";
            } finally {
                saveBtn.disabled = false;
            }
        });

        actions.append(saveBtn, status);
        card.append(badge, prompt, lookTitle, lookList, starWrap, label, textarea, actions);
        host.appendChild(card);
    });
}

async function loadCSFundamentals() {
    const subj = document.getElementById("fund-subject-filter")?.value || "all";
    try {
        const res = await authFetch(`/fundamentals/cs?subject=${encodeURIComponent(subj)}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Failed to load CS fundamentals");
        cachedCsPayload = data;
        updateSummaryStrip();
        renderSubjectNotes(data.subjects || [], subj);
        renderCSQuestions(data.questions || [], data.subjects || []);
    } catch (err) {
        showFundBanner(err.message || "Unable to load CS fundamentals.");
    }
}

async function loadHRQuestions() {
    const category = document.getElementById("fund-hr-filter")?.value || "all";
    try {
        const res = await authFetch(`/fundamentals/hr?category=${encodeURIComponent(category)}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Failed to load HR question bank");
        cachedHrPayload = data;
        const hrSelect = document.getElementById("fund-hr-filter");
        if (hrSelect && hrSelect.options.length <= 1) {
            (data.categories || []).forEach((cat) => {
                const opt = fEl("option", null, cat);
                opt.value = cat;
                hrSelect.appendChild(opt);
            });
        }
        updateSummaryStrip();
        renderHRQuestions(data.questions || []);
    } catch (err) {
        showFundBanner(err.message || "Unable to load HR bank.");
    }
}

document.addEventListener("DOMContentLoaded", async () => {
    document.getElementById("fund-tab-cs")?.addEventListener("click", () => setActiveTab("cs"));
    document.getElementById("fund-tab-hr")?.addEventListener("click", () => setActiveTab("hr"));
    document.getElementById("fund-subject-filter")?.addEventListener("change", loadCSFundamentals);
    document.getElementById("fund-hr-filter")?.addEventListener("change", loadHRQuestions);

    await Promise.all([loadCSFundamentals(), loadHRQuestions()]);
    setActiveTab("cs");
});
