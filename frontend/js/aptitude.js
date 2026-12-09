let aptitudeMode = "practice";
let currentQuestions = [];
let sessionScore = 0;
let sessionAnswered = {};
let mockSessionId = null;
let mockTimerHandle = null;
let mockDurationSeconds = 900;
let mockRemainingSeconds = 900;
let filtersPopulated = false;

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
}

document.addEventListener("DOMContentLoaded", async () => {
    const user = getUser();
    if (user) {
        const nameEl = document.getElementById("user-name");
        const expBadge = document.getElementById("user-exp-badge");
        if (nameEl) nameEl.textContent = user.name;
        if (expBadge) {
            const level = user.profile?.experience_level || "fresher";
            expBadge.textContent = level;
            expBadge.className = `experience-tag exp-${level}`;
        }
    }

    document.getElementById("company-filter")?.addEventListener("change", handleFilterChange);
    document.getElementById("category-filter")?.addEventListener("change", handleFilterChange);
    document.getElementById("reset-quiz-btn")?.addEventListener("click", () => {
        if (aptitudeMode === "practice") loadPracticeBank();
        else startTimedMockTest();
    });
    document.getElementById("mode-practice-btn")?.addEventListener("click", () => switchMode("practice"));
    document.getElementById("mode-timed-btn")?.addEventListener("click", () => switchMode("timed"));
    document.getElementById("start-timed-btn")?.addEventListener("click", startTimedMockTest);
    document.getElementById("aptitude-submit-mock-btn")?.addEventListener("click", () => submitTimedMockTest(false));

    await loadPracticeBank();
});

function showAptitudeBanner(message) {
    const banner = document.getElementById("aptitude-banner");
    if (!banner) return;
    banner.textContent = message || "";
    banner.hidden = !message;
}

function stopMockTimer() {
    if (mockTimerHandle) {
        clearInterval(mockTimerHandle);
        mockTimerHandle = null;
    }
}

function formatClock(totalSeconds) {
    const secs = Math.max(0, Math.floor(totalSeconds));
    const mins = String(Math.floor(secs / 60)).padStart(2, "0");
    const rem = String(secs % 60).padStart(2, "0");
    return `${mins}:${rem}`;
}

function switchMode(mode) {
    aptitudeMode = mode;
    showAptitudeBanner("");
    stopMockTimer();
    mockSessionId = null;
    document.getElementById("mode-practice-btn")?.classList.toggle("active", mode === "practice");
    document.getElementById("mode-timed-btn")?.classList.toggle("active", mode === "timed");
    const startBtn = document.getElementById("start-timed-btn");
    const resetBtn = document.getElementById("reset-quiz-btn");
    const timerBar = document.getElementById("aptitude-timer-bar");
    const report = document.getElementById("aptitude-mock-report");
    if (report) report.hidden = true;
    if (timerBar) timerBar.hidden = true;
    if (mode === "timed") {
        if (startBtn) startBtn.hidden = false;
        if (resetBtn) resetBtn.hidden = true;
        renderTimedIntro();
    } else {
        if (startBtn) startBtn.hidden = true;
        if (resetBtn) resetBtn.hidden = false;
        loadPracticeBank();
    }
}

function handleFilterChange() {
    if (aptitudeMode === "practice") {
        loadPracticeBank();
    } else if (!mockSessionId) {
        renderTimedIntro();
    }
}

function updateStatsStrip(stats) {
    if (!stats) return;
    document.getElementById("apt-stat-answered").textContent = String(stats.total_answered ?? 0);
    document.getElementById("apt-stat-accuracy").textContent = stats.accuracy_pct != null ? `${stats.accuracy_pct}%` : "—";
    const weak = stats.weak_topics?.[0];
    document.getElementById("apt-stat-weakest").textContent = weak ? `${weak.topic} (${weak.accuracy_pct}%)` : "No weak topics yet";
}

function populateFilters(companies, categories) {
    if (filtersPopulated) return;
    const companySelect = document.getElementById("company-filter");
    const categorySelect = document.getElementById("category-filter");
    if (companySelect && Array.isArray(companies)) {
        const allCompanies = el("option", "", "All Companies");
        allCompanies.value = "all";
        companySelect.replaceChildren(allCompanies);
        companies.forEach(company => {
            const opt = el("option", "", company);
            opt.value = company;
            companySelect.appendChild(opt);
        });
    }
    if (categorySelect && Array.isArray(categories)) {
        const allCategories = el("option", "", "All Categories");
        allCategories.value = "all";
        categorySelect.replaceChildren(allCategories);
        categories.forEach(category => {
            const opt = el("option", "", category);
            opt.value = category;
            categorySelect.appendChild(opt);
        });
    }
    filtersPopulated = true;
}

async function loadPracticeBank() {
    const wrapper = document.getElementById("questions-wrapper");
    const company = document.getElementById("company-filter")?.value || "all";
    const category = document.getElementById("category-filter")?.value || "all";
    wrapper.replaceChildren(el("div", "empty-state", "Loading server-graded questions…"));
    try {
        const res = await authFetch(`/aptitude/questions?company=${encodeURIComponent(company)}&category=${encodeURIComponent(category)}`);
        if (!res.ok) throw new Error("Could not load aptitude questions.");
        const payload = await res.json();
        populateFilters(payload.companies, payload.categories);
        updateStatsStrip(payload.stats);
        currentQuestions = payload.questions || [];
        sessionScore = 0;
        sessionAnswered = {};
        renderQuestions(false);
    } catch (error) {
        wrapper.replaceChildren(el("div", "empty-state", error.message || "Aptitude bank unavailable."));
    }
}

function renderTimedIntro() {
    const wrapper = document.getElementById("questions-wrapper");
    document.getElementById("score-counter").textContent = "Timed";
    const card = el("div", "aptitude-card glass-panel");
    card.append(
        el("h2", "", "15-Minute Placement Simulation"),
        el("p", "muted-text", "Select an optional company or category filter above, then click Start 15m Test. Your answers are graded on the server with a per-category accuracy breakdown and weak-topic diagnosis.")
    );
    wrapper.replaceChildren(card);
}

async function startTimedMockTest() {
    const wrapper = document.getElementById("questions-wrapper");
    const report = document.getElementById("aptitude-mock-report");
    const timerBar = document.getElementById("aptitude-timer-bar");
    const startBtn = document.getElementById("start-timed-btn");
    if (report) report.hidden = true;
    stopMockTimer();
    if (startBtn) startBtn.disabled = true;
    wrapper.replaceChildren(el("div", "empty-state", "Preparing timed mock test…"));

    const company = document.getElementById("company-filter")?.value || "all";
    const category = document.getElementById("category-filter")?.value || "all";
    try {
        const res = await authFetch("/aptitude/mock-test/start", {
            method: "POST",
            body: { company, category, count: 15, duration_minutes: 15 }
        });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.detail || "Could not start timed mock test.");
        mockSessionId = payload.session_id;
        currentQuestions = payload.questions || [];
        sessionScore = 0;
        sessionAnswered = {};
        mockDurationSeconds = payload.duration_seconds || 900;
        mockRemainingSeconds = mockDurationSeconds;
        document.getElementById("aptitude-timer").textContent = formatClock(mockRemainingSeconds);
        if (timerBar) timerBar.hidden = false;
        renderQuestions(true);
        mockTimerHandle = setInterval(() => {
            mockRemainingSeconds -= 1;
            document.getElementById("aptitude-timer").textContent = formatClock(mockRemainingSeconds);
            if (mockRemainingSeconds <= 0) {
                stopMockTimer();
                submitTimedMockTest(true);
            }
        }, 1000);
    } catch (error) {
        wrapper.replaceChildren(el("div", "empty-state", error.message));
    } finally {
        if (startBtn) startBtn.disabled = false;
    }
}

function updateScoreCounter(timed) {
    const counter = document.getElementById("score-counter");
    if (!counter) return;
    if (timed) {
        counter.textContent = `${Object.keys(sessionAnswered).length} / ${currentQuestions.length} answered`;
    } else {
        counter.textContent = `${sessionScore} / ${currentQuestions.length}`;
    }
}

function renderQuestions(timed) {
    const wrapper = document.getElementById("questions-wrapper");
    wrapper.replaceChildren();
    updateScoreCounter(timed);
    if (!currentQuestions.length) {
        wrapper.appendChild(el("div", "empty-state", "No questions match the selected company and category."));
        return;
    }

    currentQuestions.forEach((q, index) => {
        const card = el("div", "aptitude-card glass-panel");
        card.id = `q-card-${q.id}`;

        const header = el("div", "aptitude-header");
        const qNum = el("strong", "aptitude-qnum", `Question #${index + 1}`);
        const meta = el("div", "aptitude-meta-tags");
        meta.append(
            el("span", "aptitude-cat-tag", q.category),
            el("span", "aptitude-cat-tag", q.topic),
            el("span", `experience-tag ${q.company === "Microsoft" || q.company === "Amazon" ? "exp-experienced" : q.company === "TCS" || q.company === "Wipro" ? "exp-fresher" : "exp-intermediate"}`, `${q.company} style`)
        );
        header.append(qNum, meta);

        const questionText = el("div", "aptitude-question", q.question);
        const optionsList = el("div", "aptitude-options-list");
        const resultBox = el("div", "aptitude-result");
        resultBox.id = `result-${q.id}`;

        Object.entries(q.options || {}).forEach(([letter, text]) => {
            const optionBtn = el("button", "aptitude-option-item");
            optionBtn.type = "button";
            optionBtn.id = `opt-${q.id}-${letter}`;
            optionBtn.setAttribute("data-qid", q.id);
            optionBtn.setAttribute("data-opt", letter);
            optionBtn.append(el("span", "option-letter", letter), el("span", "", text));
            optionBtn.addEventListener("click", () => (
                timed ? handleTimedOptionSelect(q.id, letter) : handlePracticeOptionSelect(q.id, letter)
            ));
            optionsList.appendChild(optionBtn);
        });

        card.append(header, questionText, optionsList, resultBox);
        if (!timed && q.previous_attempt) {
            const prevNote = el("p", "muted-text aptitude-prev-note", `Saved status: ${q.previous_attempt.correct ? "Answered correctly earlier" : "Missed earlier — retry anytime"}`);
            card.appendChild(prevNote);
        }
        wrapper.appendChild(card);
    });
}

function handleTimedOptionSelect(qid, letter) {
    sessionAnswered[qid] = letter;
    document.querySelectorAll(`.aptitude-option-item[data-qid="${qid}"]`).forEach(btn => {
        btn.classList.toggle("selected", btn.getAttribute("data-opt") === letter);
    });
    updateScoreCounter(true);
}

async function handlePracticeOptionSelect(qid, selectedOpt) {
    if (sessionAnswered[qid]) return;
    sessionAnswered[qid] = selectedOpt;

    const optionButtons = [...document.querySelectorAll(`.aptitude-option-item[data-qid="${qid}"]`)];
    optionButtons.forEach(btn => {
        btn.disabled = true;
        if (btn.getAttribute("data-opt") === selectedOpt) btn.classList.add("selected");
    });

    const resultBox = document.getElementById(`result-${qid}`);
    if (resultBox.style) resultBox.style.display = "block";
    resultBox.className = "aptitude-result is-visible";
    resultBox.textContent = "Checking answer…";

    try {
        const res = await authFetch("/aptitude/answer", {
            method: "POST",
            body: { question_id: qid, selected_option: selectedOpt }
        });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.detail || "Could not grade answer.");

        if (payload.correct) {
            sessionScore += 1;
            resultBox.className = "aptitude-result is-visible aptitude-result-correct";
            resultBox.replaceChildren(el("strong", "", "Correct."), el("br"), document.createTextNode(payload.explanation));
        } else {
            resultBox.className = "aptitude-result is-visible aptitude-result-incorrect";
            resultBox.replaceChildren(
                el("strong", "", `Incorrect. Correct answer: ${payload.correct_option}.`),
                el("br"),
                document.createTextNode(payload.explanation)
            );
            const correctBtn = document.getElementById(`opt-${qid}-${payload.correct_option}`);
            if (correctBtn) correctBtn.classList.add("is-correct-answer");
        }
        updateScoreCounter(false);
        updateStatsStrip(payload.stats);
        trackActivity("quiz", 1, "aptitude");
    } catch (error) {
        delete sessionAnswered[qid];
        optionButtons.forEach(btn => { btn.disabled = false; btn.classList.remove("selected"); });
        resultBox.className = "aptitude-result aptitude-result-incorrect";
        resultBox.textContent = error.message;
    }
}

async function submitTimedMockTest(autoSubmitted) {
    if (!mockSessionId) return;
    showAptitudeBanner("");
    stopMockTimer();
    const submitBtn = document.getElementById("aptitude-submit-mock-btn");
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = "Grading…";
    }
    const elapsedSeconds = Math.max(1, mockDurationSeconds - mockRemainingSeconds);
    try {
        const res = await authFetch("/aptitude/mock-test/submit", {
            method: "POST",
            body: {
                session_id: mockSessionId,
                answers: sessionAnswered,
                elapsed_seconds: elapsedSeconds
            }
        });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.detail || "Could not grade mock test.");
        mockSessionId = null;
        document.getElementById("aptitude-timer-bar").hidden = true;
        updateStatsStrip(payload.stats);
        document.getElementById("score-counter").textContent = `${payload.score} / ${payload.total}`;
        renderMockReport(payload, autoSubmitted);
        trackActivity("quiz", Math.max(1, Math.round(elapsedSeconds / 60)), "aptitude-mock");
    } catch (error) {
        showAptitudeBanner(error.message || "Could not grade mock test.");
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = "Finish & Grade Test";
        }
    }
}

function renderMockReport(payload, autoSubmitted) {
    const report = document.getElementById("aptitude-mock-report");
    const wrapper = document.getElementById("questions-wrapper");
    wrapper.replaceChildren();
    report.hidden = false;
    report.replaceChildren();

    const heading = el("h2", "", autoSubmitted ? "Time Expired — Mock Test Graded" : "Timed Mock Test Report");
    const summaryLine = el("p", "muted-text", `Score: ${payload.score} / ${payload.total} (${payload.accuracy_pct}%) · Time taken: ${formatClock(payload.elapsed_seconds)}`);
    report.append(heading, summaryLine);

    const grid = el("div", "aptitude-report-grid");
    (payload.category_breakdown || []).forEach(cat => {
        const card = el("div", "aptitude-breakdown-card");
        card.append(
            el("strong", "", cat.category),
            el("p", "muted-text", `${cat.correct} / ${cat.total} correct (${cat.accuracy_pct}%)`)
        );
        grid.appendChild(card);
    });
    report.appendChild(grid);

    if (payload.weak_topics?.length) {
        const weakHeading = el("h3", "", "Topics to Drill Next");
        const weakList = el("ul", "");
        weakList.style.paddingLeft = "20px";
        weakList.style.margin = "8px 0 18px";
        payload.weak_topics.forEach(item => {
            weakList.appendChild(el("li", "", `${item.topic} (${item.category}) — ${item.correct}/${item.total} (${item.accuracy_pct}%)`));
        });
        report.append(weakHeading, weakList);
    }

    const reviewHeading = el("h3", "", "Question-by-Question Review");
    report.appendChild(reviewHeading);
    (payload.review || []).forEach((item, index) => {
        const box = el("div", "aptitude-breakdown-card");
        box.style.marginTop = "12px";
        const statusLabel = item.is_correct ? "Correct" : item.selected_option ? `Incorrect (picked ${item.selected_option})` : "Skipped";
        const title = el("strong", "", `Q${index + 1} [${item.category} · ${item.topic}] — ${statusLabel}`);
        title.style.color = item.is_correct ? "var(--accent-green)" : "var(--accent-red)";
        const qText = el("p", "", item.question);
        qText.style.margin = "6px 0";
        const answerLine = el("p", "muted-text", `Correct answer: ${item.correct_option}) ${item.options[item.correct_option]} — ${item.explanation}`);
        box.append(title, qText, answerLine);
        report.appendChild(box);
    });
}
